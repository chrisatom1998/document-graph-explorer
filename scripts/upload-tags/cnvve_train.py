"""Fit two isolated vocal classifiers. All model files stay outside the app.

See training.md. Tuning uses calibration only. The transfer command requires
the exact digest of a completed fit and never changes its parameters.
"""
import argparse
from collections import Counter, defaultdict
import csv
import hashlib
from importlib.metadata import version
from pathlib import Path
import wave

import numpy as np

from astra import digest
from catalog_freesound import rank, write
from catalog_listen import load
from cnvve_data import SPLITS
from prepare import encoder
from train import (SHORT_CLIP_SECONDS, counts, cpu_rows, display_key, fit_head, read_rows, scores, silent, unit)
from verify_astra import require

VOCAL = '5c7480ccec17d20e65d99266d4ea1a4cb3d8a9d29272fa1a87923eda0772ab8f'
TRAIN = 'd99d14943078b827fab1a39efe8e0cd44cd9f6b80248f39c4ac5ae6fb0acebfe'
METADATA = 'ce4ab5f01baa5a52b0ec892edaf137a7560743fce3a70155f8bf975c197ded1b'
SEED = 'dge-cn-proxies-v1'
TAGS = ('vocal shush', 'vocal hum')
EXCLUDED = set("""
Music Musical_instrument Human_voice Speech Chatter Speech_synthesizer Singing Whispering
Male_singing Female_singing Female_speech_and_woman_speaking Male_speech_and_man_speaking
Child_speech_and_kid_speaking Human_group_actions Conversation Crowd Screaming Shout Yell
Crying_and_sobbing Laughter Respiratory_sounds Breathing Sigh Gasp Sneeze Cough Burping_and_eructation
""".split())


def split(artist):
    code = int(rank(SEED, artist), 16) % 5
    return SPLITS[max(0, code - 2)]


def proxy_rows(work, vectors):
    train = load(work / 'train/items.json', TRAIN)
    source = work / 'meta/dev.csv'
    require(train['split'] == 'train' and train['encoder'] == encoder()
            and digest(source.read_bytes()) == METADATA, 'Wrong FSD50K inputs')
    with source.open() as f:
        refs = {'fsd50k-dev:' + row['fname']: row for row in csv.DictReader(f)}
    require(vectors.keys() <= {r['id'] for r in train['items']}, 'Unmatched training vectors')
    rows = []
    for r in train['items']:
        uid = r['id']
        path = work / 'audio' / (uid.split(':')[1] + '.wav')
        require(refs[uid]['split'] == 'train', 'Must use dev train only')
        if uid not in vectors:
            require(silent(path), 'Missing audible proxy')
            continue
        if EXCLUDED.intersection(refs[uid]['labels'].split(',')):
            continue
        with wave.open(str(path)) as w:
            seconds = w.getnframes() / w.getframerate()
        rows.append(dict(id=uid, artist='fsd:' + r['artist'], split=split(r['artist']),
                         labels={'cat:' + t: 0 for t in TAGS}, category='proxy', seconds=seconds))
    return rows


def validate(rows, vectors):
    groups, seen = {}, set()
    fingerprint = hashlib.sha256()
    for r in rows:
        require(r['artist'] and r['split'] in SPLITS and groups.setdefault(r['artist'], r['split']) == r['split'],
                'Overlapping or missing source code')
        require(r['id'] not in seen and r['id'] in vectors, 'Missing or duplicate feature')
        seen.add(r['id'])
        fingerprint.update(rank(r['id'], r['artist'], r['split'], str(r['seconds'])).encode())
    x = unit([vectors[r['id']]['embedding'] for r in rows], require_nonzero=True)
    signatures = {v.tobytes() for v in x}
    require(len(signatures) == len(rows), 'Repeated vector')
    fingerprint.update(x.astype('<f8').tobytes())
    return x, fingerprint.hexdigest()


def partition(rows, x, tag, subset):
    key = 'cat:' + tag
    idx = [i for i, r in enumerate(rows) if r['split'] == subset and key in r['labels']]
    data = [rows[i] for i in idx]
    require(data and all(r['labels'][key] in (0, 1) and r['seconds'] > 0 for r in data), 'Invalid target')
    truth = np.array([r['labels'][key] for r in data], dtype=bool)
    short = np.array([r['seconds'] <= SHORT_CLIP_SECONDS for r in data])
    group = np.array([r['artist'] for r in data])
    return data, truth, short, group, x[idx]


def one_window(x):
    return x, np.arange(len(x)), len(x)


def predict(head, windows, short):
    if head is None:
        return np.zeros(len(short), dtype=bool)
    pred = scores(head, *windows) >= head['threshold']
    return pred if head.get('oneShot') else pred & ~short


def holdout(rows, truth, short, groups, predictions):
    voice = np.array([r['category'] != 'proxy' for r in rows])
    require(short[voice].all(), 'Internal vocal test requires short recordings')
    result = {}
    for key, mask in [('vocal', voice), ('proxy', ~voice), ('combined', np.ones(len(rows), dtype=bool))]:
        support = dict(clips=int(mask.sum()), positives=int(truth[mask].sum()), groups=len(set(groups[mask])),
                       oneShots=int(short[mask].sum()))
        if key == 'proxy':
            require(not truth[mask].any(), 'Positive proxy reference')
            support.update(fp=int(predictions[mask].sum()), shortFP=int(predictions[mask & short].sum()))
        else:
            support.update(counts(truth[mask], predictions[mask]))
            support.update(truePositiveGroups=len(set(groups[mask & truth & predictions])))
        result[key] = support
    result['vocalFalseAlarms'] = dict(Counter(r['category'] for r, fp in zip(rows, voice & ~truth & predictions) if fp))
    return result


def fit(work):
    directory = work / 'cnvve'
    source = load(directory / 'items.json', VOCAL)
    vocal = source['items']
    features = read_rows(directory.glob('vectors-*.jsonl'))
    require(source['encoder'] == encoder() and features.keys() == {r['id'] for r in vocal},
            'Incomplete or mismatched vocal data')
    fsd = read_rows([work / 'train/embeddings.jsonl'])
    proxy = proxy_rows(work, fsd)
    rows = vocal + proxy
    x, fingerprint = validate(rows, {**features, **fsd})
    metadata = dict(vocalSha256=VOCAL, trainingSha256=TRAIN, metadataSha256=METADATA, encoder=encoder(),
                    featuresSha256=fingerprint, proxySeed=SEED, software={k: version(k) for k in ('scikit-learn', 'numpy')},
                    proxy=dict(Counter(r['split'] for r in proxy)), vocal=dict(Counter(r['split'] for r in vocal)))
    heads, results = {}, {}
    for tag in TAGS:
        _, train_truth, _, _, train_x = partition(rows, x, tag, 'train')
        _, truth, short, groups, cal_x = partition(rows, x, tag, 'calibration')
        head, report = fit_head(tag, train_truth, train_x, one_window(cal_x), short, groups, truth, None)
        heads[tag] = head
        results[tag] = dict(trainClips=len(train_truth), calibrationClips=len(truth), calibration=report)
    # Freeze both classifiers before scoring either internal validation split.
    target = directory / 'candidates.json'
    write(target, dict(encoder=encoder(), featuresSha256=fingerprint, heads=heads))
    metadata['candidateSha256'] = digest(target.read_bytes())
    for tag, head in heads.items():
        data, truth, short, groups, val_x = partition(rows, x, tag, 'validation')
        pred = predict(head, one_window(val_x), short)
        results[tag]['validation'] = holdout(data, truth, short, groups, pred)
    write(directory / 'fit.json', dict(metadata=metadata, results=results))
    print('Frozen candidate SHA-256', metadata['candidateSha256'])


def transfer_counts(rows, predictions, key):
    supported = [r for r in rows if key in r['labels']]
    if not supported:
        return None
    truth = np.array([r['labels'][key] for r in supported], dtype=bool)
    pred = np.array([predictions[r['id']] for r in supported], dtype=bool)
    result = dict(positives=int(truth.sum()), negatives=int((~truth).sum()),
                  positiveGroups=len({r['artist'] for r in supported if r['labels'][key]}))
    stats = counts(truth, pred)
    if not result['negatives']:
        stats = {k: stats[k] for k in ('tp', 'fn', 'recall')}
    return {**result, **stats}


def transfer(work, frozen):
    from catalog_score import ARCHIVE, audio_fingerprint, inventory_keys, source_rows

    directory = work / 'cnvve'
    fit = load(directory / 'fit.json')
    candidate = load(directory / 'candidates.json', frozen)
    require(fit['metadata']['candidateSha256'] == frozen and candidate['encoder'] == encoder()
            and candidate['featuresSha256'] == fit['metadata']['featuresSha256']
            and candidate['heads'].keys() == set(TAGS), 'Mismatched candidate')
    _, keys = inventory_keys(work)
    output = defaultdict(dict)
    for dataset in ('voices-test', 'extra-test', 'ensemble-test'):
        rows = source_rows(work, dataset, [], keys)
        identity, content = audio_fingerprint(work, dataset, rows)
        require(content == load(ARCHIVE / 'audio.json')[dataset], 'Mismatched external audio')
        features = cpu_rows(work, dataset)
        require(features.keys() == {r['id'] for r in rows} and all(identity in p.name for p in
                (work / 'cache').glob(dataset + '-files.*.jsonl') if '-wasm-' not in p.name), 'Wrong transfer cache')
        vectors, indices, seconds = [], [], []
        for i, r in enumerate(rows):
            data = features[r['id']]
            require(data['group'] == r['artist'] and abs(data['duration'] - r['seconds']) < .001
                    and data['clapAudio'] == 'file' and data['clap'], 'Mismatched external features')
            seconds.append(data['duration'])
            for window in data['clap']:
                if window['embedding'] is not None:
                    vectors.append(window['embedding'])
                    indices.append(i)
        windows = unit(vectors, require_nonzero=True), np.asarray(indices), len(rows)
        for tag, head in candidate['heads'].items():
            pred = predict(head, windows, np.asarray(seconds) <= SHORT_CLIP_SECONDS)
            values = {r['id']: v for r, v in zip(rows, pred)}
            score = transfer_counts(rows, values, display_key(tag))
            if score:
                output[dataset][tag] = score
    write(directory / 'transfer.json', dict(candidateSha256=frozen, results=output))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--transfer', metavar='CANDIDATE_SHA256')
    args = parser.parse_args()
    folder = args.work.resolve()
    require(not (folder / 'cnvve').resolve().is_relative_to(Path(__file__).resolve().parents[2]),
            'Use a private workspace')
    if args.transfer:
        transfer(folder, args.transfer)
    else:
        fit(folder)
