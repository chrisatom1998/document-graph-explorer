"""Train and screen small CLAP classifiers on FSD50K dev. Never reads eval outcomes.

Usage: OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/train.py WORK
Read train/items.json, train/embeddings.jsonl and the validation cache from
eval-tag.ts. Write candidates to WORK, never directly to the runtime assets.
"""
import argparse
import csv
import hashlib
import json
import platform
import subprocess
from importlib.metadata import version
from pathlib import Path

import numpy as np

from prepare import LICENSES, MODEL, REVISION, SEED, SOURCE, TARGETS, encoder, label_tags, target_labels

C_VALUES = (1, 10, 100)
CUTOFFS = [i / 100 for i in range(50, 100)] + [.995, .999]
# Match SHORT_CLIP_MAX_SECONDS in the worker.
SHORT_CLIP_SECONDS = 2.25
SECONDARY = ('drums', 'bell', 'clap')
EXTENDED = ('voice', 'animal sound', 'environmental sound', 'percussion', 'guitar', 'piano', 'water ambience',
            'rain ambience', 'kick', 'cymbal', 'hi-hat', 'machine ambience', 'vocal shout', 'vocal scream',
            'whisper', 'bass guitar', 'crash cymbal', 'mallet instrument', 'organ')
SCREENS = {'primary': TARGETS, 'secondary': SECONDARY, 'extended': EXTENDED}
CATALOG = json.loads((MODEL.parents[1] / 'src/audio/djCatalog.json').read_text())['categories']


def target_group(tag):
    groups = [c['group'] for c in CATALOG if c['label'] == tag]
    if len(groups) != 1 or groups[0] not in ('source', 'production'):
        raise ValueError('Unknown or ambiguous classifier group for ' + tag)
    return groups[0]


def display_key(tag):
    if tag == 'vocal breath':
        return 'source:breath'
    return ('source:' if target_group(tag) == 'source' else 'effect:') + tag


def unit(x, *, require_nonzero=False):
    x = np.asarray(x, dtype=float)
    if x.ndim != 2 or x.shape[1] != 512 or not np.isfinite(x).all():
        raise ValueError('Expected finite 512-dimensional CLAP vectors')
    norms = np.linalg.norm(x, axis=1, keepdims=True)
    if require_nonzero and np.any(norms < 1e-12):
        raise ValueError('A zero CLAP vector is not evidence')
    return x / np.maximum(norms, 1e-12)


def read_rows(paths):
    rows = {}
    for path in sorted(paths):
        with path.open() as f:
            for line in f:
                row = json.loads(line)
                if row['id'] in rows:
                    raise ValueError('Duplicate clip in feature cache')
                rows[row['id']] = row
    return rows


def cpu_rows(work, name):
    """The WASM cache uses the same encoder digest with an extra backend suffix."""
    pattern = name + '-files.*.' + encoder()['sha256'][:8] + '-*.jsonl'
    return read_rows(path for path in (work / 'cache').glob(pattern) if '-wasm-' not in path.name)


def validate_splits(train, val, dev_splits):
    if (train['source'] != SOURCE or val['source'] != SOURCE or train['revision'] != REVISION
            or val['revision'] != REVISION or train['split'] != 'train' or not val['split'].startswith('dev,')
            or train['seed'] != SEED or train['encoder'] != encoder()):
        raise ValueError('Use the pinned FSD50K dev splits and CLAP encoder')
    if {i['artist'].casefold() for i in train['items']} & {i['artist'].casefold() for i in val['items']}:
        raise ValueError('Training and validation uploaders overlap')
    seen = set()
    for split, dataset in [('train', train), ('val', val)]:
        for item in dataset['items']:
            clip = item['id']
            prefix, _, uploader = item['artist'].partition(':')
            if clip in seen or dev_splits.get(clip) != split or prefix != 'freesound-user' or not uploader:
                raise ValueError('Unexpected split, duplicate clip or missing uploader for ' + clip)
            seen.add(clip)
            if split == 'train' and item['license'] not in LICENSES:
                raise ValueError('Unexpected training license for ' + clip)
            labels = item['labels']
            required = TARGETS if split == 'train' else [*TARGETS, 'breath', 'vocal gasp']
            if any(labels.get('cat:' + t) not in (0, 1, 'present', 'absent') for t in required):
                raise ValueError('Incomplete ground truth for ' + clip)


def silent(path):
    # Verify a missing training vector independently. Only the two skips in
    # embed-clap.mjs are allowed. A decode failure or interrupted run must fail.
    raw = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(path), '-t', '10',
                                 '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'])
    audio = np.frombuffer(raw, dtype='<f4').astype(float)
    return len(audio) < 4800 or np.mean(audio ** 2) < 1e-8


def secondary_rows(items, classes, targets=SECONDARY):
    # Reuse the exact primary sample and order. In particular, drums includes
    # individual hits as defined by the public benchmark's label overrides.
    result = []
    for item in items:
        tags = label_tags(classes[item['id']])
        # The FSD mapping already labels electric and acoustic guitar as
        # guitar. This keeps the target aligned with the app's merged name.
        labels = {'cat:' + tag: int(tag in tags) for tag in targets}
        for key, value in labels.items():
            if key in item['labels'] and item['labels'][key] not in (value, 'present' if value else 'absent'):
                raise ValueError('Inconsistent secondary target for ' + item['id'])
        result.append({**item, 'labels': labels})
    return result


def load(work, meta, screen='primary'):
    train = json.loads((work / 'train/items.json').read_text())
    val = json.loads((work / 'tune/tune.json').read_text())
    targets = SCREENS[screen]
    with (meta / 'dev.csv').open() as f:
        validate_splits(train, val, {'fsd50k-dev:' + r['fname']: r['split'] for r in csv.DictReader(f)})
    if screen != 'primary':
        selected = {item['id'] for dataset in (train, val) for item in dataset['items']}
        with (meta / 'dev.csv').open() as f:
            classes = {'fsd50k-dev:' + r['fname']: r['labels'].split(',') for r in csv.DictReader(f)
                       if 'fsd50k-dev:' + r['fname'] in selected}
        for dataset in (train, val):
            dataset['items'] = secondary_rows(dataset['items'], classes, targets)
    a = read_rows([work / 'train/embeddings.jsonl'])
    # Only the native-rate file cache made with the same CPU q8 encoder.
    b = cpu_rows(work, 'tune')
    if a.keys() - {i['id'] for i in train['items']} or b.keys() != {i['id'] for i in val['items']}:
        raise ValueError('Incomplete or stale feature cache')
    training = []
    for item in train['items']:
        if item['id'] in a:
            training.append(item)
        elif not silent(work / 'audio' / (item['id'].split(':')[-1] + '.wav')):
            raise ValueError('Missing training vector for ' + item['id'])
    x = unit([a[i['id']]['embedding'] for i in training], require_nonzero=True)
    windows, clip, totals, short = [], [], [], []
    keys = {display_key(t): 'cat:' + t for t in targets}
    for idx, item in enumerate(val['items']):
        row = b[item['id']]
        if row['group'] != item['artist'] or row['clapAudio'] != 'file' or not row['clap']:
            raise ValueError('Incorrect validation features for ' + item['id'])
        short.append(row['duration'] <= SHORT_CLIP_SECONDS)
        totals.append(len(row['clap']))
        if screen == 'primary':
            item['labels'] = target_labels(k[4:] for k, v in item['labels'].items() if v in (1, 'present'))
        # The evaluator resolves aliases through MERGED_DJ_LABELS. Check that
        # the raw FSD annotation and the resolved display identity agree.
        if 'labels' in row and any(row['labels'].get(k) != item['labels'][v] for k, v in keys.items()):
            raise ValueError('Validation labels disagree with the app display for ' + item['id'])
        for w in row['clap']:
            if w['embedding'] is not None:
                windows.append(w['embedding'])
                clip.append(idx)
    if not windows:
        raise ValueError('No validation vectors')
    windows = unit(windows, require_nonzero=True)
    if {row.tobytes() for row in x} & {row.tobytes() for row in windows}:
        raise ValueError('Identical CLAP windows in training and validation')
    return (training, val['items'], x, windows, np.array(clip), np.array(totals), np.array(short),
            len(train['items']) - len(training))


def counts(y, pred):
    tp = int((y & pred).sum())
    fp = int((~y & pred).sum())
    fn = int((y & ~pred).sum())
    return dict(tp=tp, fp=fp, fn=fn, precision=tp / max(1, tp + fp), recall=tp / max(1, tp + fn),
                f1=2 * tp / max(1, 2 * tp + fp + fn))


def scores(head, windows, indices, size, totals=None):
    # Use the serialized coefficients. Silent clips remain at zero.
    logits = windows @ head['weights'] + head['bias']
    p = 1 / (1 + np.exp(-np.clip(logits, -35, 35)))
    result = np.zeros(size)
    np.maximum.at(result, indices, p)
    # Match sustainedHeadMissing: the app counts every scheduled window
    # toward the vote range, but only audible windows can supply a score.
    minimum = head.get('minWindows')
    if minimum:
        count = np.bincount(indices, minlength=size)
        scheduled = count if totals is None else np.asarray(totals)
        if scheduled.shape != count.shape or np.any(scheduled < count):
            raise ValueError('Invalid scheduled window counts')
        vote = (scheduled >= minimum) & (scheduled <= 5)
        result[vote & (count < minimum)] = 0
        vote &= count >= minimum
        ordered = np.lexsort((-p, indices))
        offset = np.cumsum(count) - count
        result[vote] = p[ordered[offset[vote] + minimum - 1]]
    return result


def pick(y, probabilities, short, artists):
    # Only enable one-shot routing with direct evidence on short clips.
    trials = []
    for cutoff in CUTOFFS:
        pred = probabilities >= cutoff
        hits = counts(y[short], pred[short])
        one_shot = (hits['precision'] >= .70 and hits['recall'] >= .30 and hits['tp'] >= 3
                    and len(set(artists[pred & y & short])) >= 2)
        if not one_shot:
            pred &= ~short
        row = counts(y, pred)
        valid = (row['precision'] >= .70 and row['recall'] >= .30 and row['tp'] >= 8
                 and len(set(artists[pred & y])) >= 3)
        trials.append(dict(row, threshold=cutoff, oneShot=one_shot, short=counts(y[short], pred[short]), eligible=valid))
    return max(trials, key=lambda r: (r['eligible'], r['f1'], r['precision'], r['threshold']))


def fit_head(tag, y, x, validation, short, artists, truth, old):
    from sklearn.linear_model import LogisticRegression

    if min(y.sum(), (~y).sum()) < 15:
        raise ValueError('Insufficient training support for ' + tag)
    heads, trials = [], []
    for c in C_VALUES:
        model = LogisticRegression(C=c, class_weight='balanced', solver='lbfgs', max_iter=1000, tol=1e-7).fit(x, y)
        if model.n_iter_.max() >= 1000:
            raise ValueError('Training did not converge for ' + tag)
        head = dict(group=target_group(tag), label=tag,
                    weights=np.round(model.coef_[0], 7).tolist(), bias=float(round(model.intercept_[0], 7)))
        if old and old.get('minWindows'):
            head['minWindows'] = old['minWindows']
        row = pick(truth, scores(head, *validation), short, artists)
        head['threshold'] = row['threshold']
        if row['oneShot']:
            head['oneShot'] = True
        if (old and old.get('maybe')) or row['recall'] < .5:
            head['maybe'] = True
        heads.append(head)
        trials.append(dict(row, C=c))
    best = max(trials, key=lambda r: (r['eligible'], r['f1'], r['precision'], -r['C']))
    prior = None
    if old:
        pred = scores(old, *validation) >= old['threshold']
        if not old.get('oneShot'):
            pred &= ~short
        prior = dict(counts(truth, pred), short=counts(truth[short], pred[short]))
    result = dict(train=int(y.sum()), validation=int(truth.sum()), prior=prior, trials=trials,
                  best=best if best['eligible'] else None)
    return heads[trials.index(best)] if best['eligible'] else None, result


def merge(base, candidates, screen='primary'):
    # Write a *local* model for --learned replay. Do not touch runtime files.
    heads = {(h['group'], h['label']): h for h in base['heads']}
    heads.update({(h['group'], h['label']): h for h in candidates})
    suffix = '+upload-tags-' + ('dev' if screen == 'primary' else screen) + '-candidate'
    return {**base, 'revision': base['revision'] + suffix, 'heads': list(heads.values())}


def digest(value):
    return hashlib.sha256(json.dumps(value, separators=(',', ':'), sort_keys=True).encode()).hexdigest()


def fit(work, meta, base_path, screen='primary'):
    train, val, x, windows, indices, totals, short, skipped = load(work, meta, screen)
    frozen = hashlib.sha256(digest([i['id'] for i in train + val]).encode())
    for data in (x, windows, indices, totals, short):
        frozen.update(data.tobytes())
    out = work / 'train'
    if screen != 'primary':
        primary = out / 'provenance.json'
        if primary.exists() and json.loads(primary.read_text()).get('featuresSha256') != frozen.hexdigest():
            raise ValueError('Secondary screen must use the same clips and vectors as the primary screen')
        out = out / screen
        out.mkdir(exist_ok=True)
    base = json.loads(base_path.read_text())
    if base['encoder'] != encoder()['id']:
        raise ValueError('Incompatible CLAP encoder')
    heads, results = [], {}
    artists = np.array([i['artist'] for i in val])
    targets = SCREENS[screen]
    for tag in targets:
        y, truth = (np.array([i['labels']['cat:' + tag] in (1, 'present') for i in items]) for items in (train, val))
        old = next((h for h in base['heads'] if h['label'] == tag and h['group'] == target_group(tag)), None)
        candidate, result = fit_head(tag, y, x, (windows, indices, len(val), totals), short, artists, truth, old)
        if candidate:
            heads.append(candidate)
        results[tag] = result
        print(tag, result['best'] or 'no candidate met the validation criteria')
    for name, data in [('candidates', heads), ('results', results), ('learned', merge(base, heads, screen))]:
        (out / (name + '.json')).write_text(json.dumps(data, indent=None if name == 'learned' else 2) + '\n')
    lock = json.loads((MODEL.parents[1] / 'package-lock.json').read_text())['packages']
    packages = {p: version(p) for p in ('numpy', 'scipy', 'scikit-learn')}
    packages.update({p: lock['node_modules/' + p]['version'] for p in ('@huggingface/transformers', 'onnxruntime-node')})
    provenance = dict(source=SOURCE, revision=REVISION, encoder=encoder(), base=base['revision'],
                      targets=targets, featuresSha256=frozen.hexdigest(),
                      baseSha256=hashlib.sha256(base_path.read_bytes()).hexdigest(),
                      train=len(train), skipped=skipped, validation=len(val),
                      trainUploaders=len({i['artist'] for i in train}), validationUploaders=len(set(artists)),
                      trainSetSha256=digest([(i['id'], i['artist'], i['labels']) for i in train]),
                      validationSetSha256=digest([(i['id'], i['artist'], i['labels']) for i in val]),
                      candidatesSha256=hashlib.sha256((out / 'candidates.json').read_bytes()).hexdigest(),
                      python=platform.python_version(), packages=packages)
    (out / 'provenance.json').write_text(json.dumps(provenance, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--meta', type=Path, help='Directory with the pinned dev.csv. Defaults to WORK/meta')
    parser.add_argument('--base', type=Path, default=MODEL / 'learned.json', help='Model for local comparison and replay')
    screens = parser.add_mutually_exclusive_group()
    screens.add_argument('--secondary', dest='screen', action='store_const', const='secondary',
                         help='Screen drums, bell and clap on the same frozen sample')
    screens.add_argument('--extended', dest='screen', action='store_const', const='extended',
                         help='Screen the other supported catalog labels, preserving the previous reports')
    args = parser.parse_args()
    fit(args.work, args.meta or args.work / 'meta', args.base, args.screen or 'primary')
