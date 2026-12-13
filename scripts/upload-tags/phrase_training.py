"""Evaluate a sustained synthesizer head over the app's existing CLAP embeddings.

Use the NSynth prefix prepared by note_training_data.py and the licensed
FSD50K training vectors. Store derived audio, attribution,
embeddings and candidate files in WORK/train-phrases outside the checkout.

python scripts/upload-tags/phrase_training.py prepare WORK
THREADS=1 node scripts/embed-clap.mjs WORK/train-phrases/manifest.json WORK/train-phrases/embeddings.jsonl
OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/phrase_training.py fit WORK --base BASE_LEARNED_JSON
"""
import argparse
import csv
import hashlib
import io
import json
import wave
from collections import Counter, defaultdict
from importlib.metadata import version
from pathlib import Path

import numpy as np

import note_training_data as notes
from prepare import MODEL, encoder
from short_instruments import safe_negative
from train import CUTOFFS, C_VALUES, SHORT_CLIP_SECONDS, counts, cpu_rows, digest, read_rows, scores, unit, validate_splits

SEED = 'upload-synth-phrases-v1'
TAG = 'synthesizer'
VALID = ('valid-note', 'valid-loop', 'valid-phrase', 'valid-tail')
FSD = ('shortSamples', 'medium')
BASE = 'd5ced61748e4571be9b10a12ce747e03aa2c5d146567b096c3128a9ccee70b11'
KEY = 'source:' + TAG
AGREEMENT = .5495
# The common agreement score keeps the calibration comparable across
# durations. Also record the stricter 30–60 s rule used in display replay.
LOOP_AGREEMENT = .75


def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def rank(key):
    return hashlib.sha256((SEED + '/' + key).encode()).digest()


def positive(name):
    family, source, _ = name.rsplit('_', 2)
    return TAG in notes.nsynth_labels(family, source)


def groups(records):
    """Select one velocity per pitch, in deterministic pseudorandom order."""
    pools = defaultdict(dict)
    for item, pcm in records:
        name, pitch = item['instrument'], item['pitch']
        if notes.reserved(name):
            raise ValueError('Reserved instrument in phrase training')
        key = rank(item['name'])
        if pitch not in pools[name] or key < pools[name][pitch][0]:
            pools[name][pitch] = key, item, pcm
    return {name: [(item, pcm) for _, item, pcm in sorted(pool.values())]
            for name, pool in pools.items() if len(pool) >= 3}


def choose(pools):
    """Pair each mixed positive with a negative on the identical backing."""
    ordered = sorted(pools, key=rank)
    for name in ordered:
        delay = 1 if rank('speed/' + name)[0] % 2 else 2
        yield 'solo', name, name, delay
    synths = [name for name in ordered if positive(name)]
    others = [name for name in ordered if not positive(name)]
    if len(others) < 2:
        raise ValueError('Need two non-synthetic instruments')
    for i, synth in enumerate(synths):
        backing, other = others[i % len(others)], others[(i + 1) % len(others)]
        yield 'mixed', backing, synth, 2
        yield 'mixed', backing, other, 2


def render(pools, kind, backing, target, step):
    def take(name, index):
        return pools[name][index % len(pools[name])]

    if kind == 'solo':
        seq = [take(target, i % 5) for i in range(10 // step)]
    else:
        seq = [take(backing, i) for i in range(3)] + [take(target, i + 5) for i in range(2)]
    pcm = np.concatenate([notes.samples(np.frombuffer(raw, '<i2'), step) for _, raw in seq])
    if len(pcm) != notes.RATE * 10:
        raise ValueError('Expected exactly 10 seconds of training audio')
    data = io.BytesIO()
    with wave.open(data, 'wb') as wav:
        wav.setparams((1, 2, notes.RATE, len(pcm), 'NONE', 'not compressed'))
        wav.writeframes(pcm.tobytes())
    wav_bytes = data.getvalue()
    item = dict(id=f'nsynth:phrase-{kind}-{backing}-{target}', kind=kind, step=step,
                backing=backing, target=target, synth=positive(target),
                notes=[{'name': row['name'], 'sha256': row['sourceSha256']} for row, _ in seq],
                sha256=hashlib.sha256(wav_bytes).hexdigest())
    return item, wav_bytes


def prepare(work):
    folder = work / 'train-phrases'
    archive = work / 'train-notes/prefix.gz'
    if archive.stat().st_size != notes.PREFIX_BYTES or sha(archive) != notes.REVISION:
        raise ValueError('Prepare the pinned NSynth prefix using note_training_data.py first')
    pools = groups(notes.candidates(archive))
    validation = {i['artist'] for name in VALID
                  for i in json.loads((work / name / (name + '.json')).read_text())['items']}
    if validation.intersection(pools):
        raise ValueError('Training and validation instruments overlap')
    audio = folder / 'audio'
    audio.mkdir(exist_ok=True, parents=True)
    previous = None
    if any(folder.glob('*.jsonl')):
        old = json.loads((folder / 'items.json').read_text())
        if old['encoder'] != encoder() or old['seed'] != SEED or old['revision'] != notes.REVISION:
            raise ValueError('Use a fresh folder for different training inputs')
        previous = {item['id']: item['sha256'] for item in old['items']}
    items, clips = [], []
    for spec in choose(pools):
        item, data = render(pools, *spec)
        if previous is not None and previous.get(item['id']) != item['sha256']:
            raise ValueError('Changed phrase with cached embedding')
        path = audio / (item['id'].split(':')[1] + '.wav')
        if not path.exists() or sha(path) != item['sha256']:
            path.write_bytes(data)
        clips.append(dict(id=item['id'], path=str(path.resolve())))
        items.append(item)
    metadata = dict(source=notes.SOURCE, revision=notes.REVISION, split='train', seed=SEED,
                    encoder=encoder(), license=notes.LICENSE, instruments=len(pools), items=items,
                    attribution='NSynth, Google Inc. (2017), https://magenta.tensorflow.org/datasets/nsynth',
                    transform='1 or 2 s notes with 10 ms fade-outs. Mixed phrases switch instruments after 6 s.')
    (folder / 'items.json').write_text(json.dumps(metadata) + '\n')
    (folder / 'manifest.json').write_text(json.dumps({'clips': clips}) + '\n')
    print(len(items), 'phrases from', len(pools), 'instruments', Counter((i['kind'], i['synth']) for i in items))


def load_json(path):
    return json.loads(path.read_text())


def training(work, folder, validation):
    root = work / folder
    source = load_json(root / 'items.json')
    phrases = folder == 'train-phrases'
    expected = dict(source=notes.SOURCE, revision=notes.REVISION, seed=SEED if phrases else notes.SEED,
                    license=notes.LICENSE, split='train', encoder=encoder())
    if any(source.get(k) != v for k, v in expected.items()):
        raise ValueError('Incorrect NSynth training provenance')
    vectors = read_rows([root / 'embeddings.jsonl'])
    rows = source['items']
    if len(vectors) != len(rows) or vectors.keys() != {i['id'] for i in rows}:
        raise ValueError('Expected complete embeddings for ' + folder)
    result = []
    for item in rows:
        if phrases:
            target, backing = item['target'], item['backing']
            actual = item['synth']
            key = f"nsynth:phrase-{item['kind']}-{backing}-{target}"
            if (item['kind'] not in ('mixed', 'solo') or (target != backing and positive(backing))
                    or ((target == backing) != (item['kind'] == 'solo'))):
                raise ValueError('Unexpected source in mixed phrase')
        else:
            target = backing = item['artist']
            actual = item['labels']['cat:' + TAG]
            key = 'nsynth:train-hit-' + item['name']
            if (item['license'] != notes.LICENSE or item['seconds'] not in notes.DURATIONS
                    or not item['name'].startswith(target + '-')):
                raise ValueError('Unexpected note license or duration')
        if any(notes.reserved(name) or name in validation for name in (target, backing)):
            raise ValueError('Reserved or overlapping NSynth instrument')
        if item['id'] != key or actual != positive(target):
            raise ValueError('Inconsistent NSynth sample ID or labels')
        if phrases and sha(root / 'audio' / (key.split(':')[1] + '.wav')) != item['sha256']:
            raise ValueError('Training audio differs from manifest')
        result.append((key, target, positive(target), vectors[key]['embedding']))
    return result


def field_examples(work):
    train = load_json(work / 'train/items.json')
    val = load_json(work / 'tune/tune.json')
    with (work / 'meta/dev.csv').open() as f:
        meta = {'fsd50k-dev:' + r['fname']: r for r in csv.DictReader(f)}
    validate_splits(train, val, {uid: r['split'] for uid, r in meta.items()})

    def eligible(item):
        return safe_negative(set(meta[item['id']]['labels'].split(',')), TAG)

    durations = load_json(work / 'train/durations.json')
    vectors = read_rows([work / 'train/embeddings.jsonl'])
    if set(durations) != {i['id'] for i in train['items']} or any(not 0 < s < float('inf') for s in durations.values()):
        raise ValueError('Invalid FSD training durations')
    real = [i for i in train['items'] if eligible(i) and SHORT_CLIP_SECONDS < durations[i['id']] <= 60]
    # A missing vector is permitted only for a silence already verified by the FSD training pipeline.
    for item in real:
        if item['id'] not in vectors:
            from train import silent
            if not silent(work / 'audio' / (item['id'].split(':')[1] + '.wav')):
                raise ValueError('Missing FSD training vector')
    examples = [(i['id'], 'FSD50K', False, vectors[i['id']]['embedding']) for i in real if i['id'] in vectors]
    dev = [i for i in val['items'] if eligible(i)]
    if not examples or not dev:
        raise ValueError('Missing FSD proxy negatives')
    return examples, dev


def validation_rows(work, name, items):
    if name not in (*VALID, 'tune'):
        raise ValueError('Only development caches may be loaded')
    cache = cpu_rows(work, name)
    ids = {item['id'] for item in items}
    if len(items) != len(ids) or not ids <= cache.keys() or (name != 'tune' and ids != cache.keys()):
        raise ValueError('Incomplete or mismatched validation cache for ' + name)
    rows = []
    durations = {'valid-note': (4,), 'valid-phrase': (10, 15, 20, 25),
                 'valid-tail': (15, 25), 'valid-loop': (35,)}
    for item in items:
        uid, artist = item['id'], item['artist']
        row = cache[uid]
        if (row['group'] != artist or row['clapAudio'] != 'file' or not row['clap'] or not row['tagger']
                or not 0 < row['duration'] < float('inf')):
            raise ValueError('Incomplete or incorrectly assigned input ' + uid)
        if name == 'tune':
            if row['labels'].get(KEY):
                raise ValueError('Labeled synthesizer in the FSD control')
            if not SHORT_CLIP_SECONDS < row['duration'] <= 30:
                continue
        elif (not uid.startswith('nsynth:' + name + '-' + artist + '-')
              or row['duration'] not in durations[name]
              or item['labels']['cat:' + TAG] != positive(artist) or row['labels'][KEY] != positive(artist)):
            raise ValueError('Incorrect NSynth validation label or duration')
        rows.append(row)
    return rows


def validation_features(rows, tag_index):
    if not rows:
        raise ValueError('Missing validation cohort')
    windows, clips, tagger = [], [], []
    for i, row in enumerate(rows):
        for block in row['clap']:
            if block['embedding'] is not None:
                clips.append(i)
                windows.append(block['embedding'])
        tables = row['tagger'] + ([row['tail']] if row.get('tail') else [])
        tagger.append(max(t['scores'][tag_index] for t in tables))
    if not windows:
        raise ValueError('No audible validation windows')
    return dict(ids=[r['id'] for r in rows], groups=[r['group'] for r in rows],
                truth=np.array([bool(r['labels'].get(KEY)) for r in rows]),
                windows=unit(windows, require_nonzero=True), indices=np.array(clips), tagger=np.array(tagger))


def load(work):
    datasets = {name: load_json(work / name / (name + '.json'))['items'] for name in VALID}
    held = {i['artist'] for items in datasets.values() for i in items}
    phrases = training(work, 'train-phrases', held)
    hits = training(work, 'train-notes', held)
    real, dev = field_examples(work)
    tag_index = load_json(MODEL.parent / 'tagger-model/model.json')['classes'].index(TAG)
    fsd = validation_rows(work, 'tune', dev)
    cohorts = {name: validation_features(validation_rows(work, name, items), tag_index)
               for name, items in datasets.items()}
    for name in FSD:
        rows = [r for r in fsd if (r['duration'] >= 10) == (name == 'medium')]
        cohorts[name] = validation_features(rows, tag_index)
    data = phrases + real + hits
    x = unit([v for _, _, _, v in data], require_nonzero=True)
    y = np.array([v for _, _, v, _ in data])
    names = np.array([name.rsplit('_', 1)[0] for _, name, _, _ in data])
    vectors = {v.tobytes() for v in x}
    if any(v.tobytes() in vectors for s in cohorts.values() for v in s['windows']):
        raise ValueError('Identical CLAP features in training and validation')
    info = dict(phrases=len(phrases), augmentingNotes=len(hits), fsdNegatives=len(real),
                trainInstruments=len({name for _, name, _, _ in phrases + hits}),
                phraseInstruments=len({name for _, name, _, _ in phrases}),
                validationInstruments=len(held), trainingIdsSha256=digest([row[0] for row in data]))
    frozen = hashlib.sha256(x.tobytes() + y.tobytes())
    frozen.update(digest(names.tolist()).encode())
    for cohort in cohorts.values():
        frozen.update(digest([cohort['ids'], cohort['groups']]).encode())
        for key in ('truth', 'windows', 'indices', 'tagger'):
            frozen.update(cohort[key].tobytes())
    info['featuresSha256'] = frozen.hexdigest()
    return x, y, names, cohorts, info


def metrics(data, pred):
    truth = data['truth']
    n = len(truth)
    if not truth.any():
        return dict(n=n, fp=int(pred.sum()), falsePositiveRate=float(pred.mean()))
    instruments = {name for name, ok in zip(data['groups'], truth & pred) if ok}
    return dict(n=n, instruments=len(instruments), **counts(truth, pred))


def measure(cohorts, probabilities, cutoff):
    result = {}
    for name, data in cohorts.items():
        hit = probabilities[name] >= cutoff
        result[name] = dict(head=metrics(data, hit), both=metrics(data, hit & (data['tagger'] >= AGREEMENT)))
        if name == 'valid-loop':
            result[name]['loopAgreement'] = metrics(data, hit & (data['tagger'] >= LOOP_AGREEMENT))
    return result


def screen(result):
    # Prefixes reuse the same notes as the loops. Do not give them a second
    # vote. Reserve the instrument-change endings for diagnosis as well.
    targets = [result[name][rule] for name in ('valid-note', 'valid-loop') for rule in ('head', 'both')]
    qualifies = all(row['precision'] >= .60 and row['recall'] >= .5 and row['instruments'] >= 2 for row in targets)
    controls = [result[name]['head'] for name in FSD]
    eligible = qualifies and all(row['falsePositiveRate'] <= .01 for row in controls)
    return dict(eligible=eligible, meanF1=sum(row['f1'] for row in targets) / len(targets),
                falseAlarms=sum(row['fp'] for row in controls))


def predictions(head, cohorts):
    return {k: scores(head, v['windows'], v['indices'], len(v['truth'])) for k, v in cohorts.items()}


def quality(row):
    return row['eligible'], row['meanF1'], -row['falseAlarms'], -row.get('C', 0), row['threshold']


def calibrate(head, cohorts):
    p = predictions(head, cohorts)
    trials = []
    for cutoff in CUTOFFS:
        result = measure(cohorts, p, cutoff)
        trials.append(dict(threshold=cutoff, **screen(result), metrics=result))
    return max(trials, key=quality)


def example_weights(names, y, balance, field_weight):
    """Reduce the dominance of bass synths and easily distinguished field recordings."""
    weights = np.where(names == 'FSD50K', field_weight, 1.)
    if balance:
        family = Counter(names[y])
        mean = y.sum() / len(family)
        weights[y] = [min(3., (mean / family[name]) ** .5) for name in names[y]]
    # Keep each class's total training weight fixed as its mix changes.
    for mask in (y, ~y):
        weights[mask] /= weights[mask].mean()
    return weights


def fit_models(x, y, names, cohorts, augmented):
    from sklearn.linear_model import LogisticRegression

    models = []
    variants = [(False, False, 1.)] + [(True, balance, weight) for balance in (False, True) for weight in (1., .25)]
    for use_hits, balance, weight in variants:
        limit = len(x) if use_hits else len(x) - augmented
        if min(y[:limit].sum(), (~y[:limit]).sum()) < 15:
            raise ValueError('Insufficient examples')
        weights = example_weights(names[:limit], y[:limit], balance, weight)
        for c in C_VALUES:
            clf = LogisticRegression(C=c, solver='lbfgs', class_weight='balanced', max_iter=1000, tol=1e-7)
            clf.fit(x[:limit], y[:limit], sample_weight=weights)
            if clf.n_iter_.max() >= 1000:
                raise ValueError('Training did not converge')
            head = dict(group='source', label=TAG, weights=np.round(clf.coef_[0], 7).tolist(),
                        bias=float(round(clf.intercept_[0], 7)))
            best = dict(C=c, augment=use_hits, familyBalance=balance, fieldWeight=weight, train=limit,
                        positives=int(y[:limit].sum()), **calibrate(head, cohorts))
            models.append((quality(best), dict(head, threshold=best['threshold']), best))
    _, candidate, selected = max(models, key=lambda m: m[0])
    return candidate if selected['eligible'] else None, selected, [m[2] for m in models]


def fit(work, base):
    if sha(base) != BASE:
        raise ValueError('Use the original learned.json from 0470ead')
    original = next(h for h in load_json(base)['heads'] if h['label'] == TAG and h['group'] == 'source')
    x, y, names, cohorts, info = load(work)
    prior = measure(cohorts, predictions(original, cohorts), original['threshold'])
    head, selected, trials = fit_models(x, y, names, cohorts, info['augmentingNotes'])
    out = work / 'train-phrases'

    def save(file, value):
        (out / file).write_text(json.dumps(value, allow_nan=False, indent=2) + '\n')

    save('candidates.json', [head] if head else [])
    save('results.json', dict(agreement=AGREEMENT, loopAgreement=LOOP_AGREEMENT,
                              prior=prior, thresholdOnly=calibrate(original, cohorts),
                              trials=trials, selected=selected if head else None))
    provenance = dict(encoder=encoder(), baseSha256=BASE, nsynth=notes.REVISION,
                      fsd=load_json(work / 'train/items.json')['revision'], seed=SEED,
                      candidatesSha256=sha(out / 'candidates.json'), inputSha256=sha(out / 'items.json'),
                      packages={k: version(k) for k in ('numpy', 'scipy', 'scikit-learn')}, **info)
    save('provenance.json', provenance)
    print({k: v for k, v in selected.items() if k != 'metrics'})
    for name, row in selected['metrics'].items():
        print(name, 'prior', prior[name], 'candidate', row)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('step', choices=['prepare', 'fit'])
    parser.add_argument('work', type=Path)
    parser.add_argument('--base', type=Path, help='Original 0470ead learned.json for comparison')
    args = parser.parse_args()
    if args.step == 'prepare':
        prepare(args.work)
    elif args.base:
        fit(args.work, args.base)
    else:
        parser.error('fit requires --base')
