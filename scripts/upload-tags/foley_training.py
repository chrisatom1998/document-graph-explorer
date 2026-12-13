"""Fit compact foley centroids from FSD50K training positives and screen on tune only.

OPENBLAS_NUM_THREADS=1 python scripts/upload-tags/foley_training.py WORK --base BASE/learned.json
The fixed thresholds were chosen on tune. The reported development scores
exclude app-level evidence from other tags and cannot certify a release.
"""
import argparse
import base64
import hashlib
import json
import platform
from pathlib import Path

import numpy as np

from assemble import LEARNED, sha
from prepare import MODEL, REVISION, SOURCE, encoder
from train import counts, digest, load, read_rows, unit

K, CUTOFF, AGREEMENT, THROUGH = 2, .70, .15, 30
TAG = 'cat:foley'


def clusters(x):
    """Merge the most similar small groups. Attach a final orphan to its nearest group."""
    if len(x) < 3:
        raise ValueError('Foley centroids require at least three clips')
    groups = [[i] for i in range(len(x))]
    centers = x.copy()
    while any(len(g) < 3 for g in groups):
        small = np.array([len(g) < 3 for g in groups])
        sims = centers @ centers.T
        np.fill_diagonal(sims, -np.inf)
        sims[~small, :] = -np.inf
        if small.sum() > 1:
            sims[:, ~small] = -np.inf
        # argmax resolves ties in the pinned manifest order.
        i, j = np.unravel_index(sims.argmax(), sims.shape)
        groups[i].extend(groups[j])
        centers[i] = unit(x[groups[i]].mean(axis=0, keepdims=True), require_nonzero=True)[0]
        del groups[j]
        centers = np.delete(centers, j, axis=0)
    return groups, centers


def encode(centers):
    v = centers.astype(np.float32)
    q = np.rint(v / np.abs(v).max(axis=1, keepdims=True) * 127).astype(np.int8)
    return base64.b64encode(q.tobytes()).decode()


def scores(examples, windows, indices, size):
    # Match decodeBank's Float32Array. Compare to aggregates only, with no background subtraction.
    bank = np.frombuffer(base64.b64decode(examples, validate=True), dtype=np.int8).reshape(-1, 512)
    if len(bank) < K:
        raise ValueError('Too few foley centroids')
    similarity = windows @ unit(bank, require_nonzero=True).astype(np.float32).T
    result = np.zeros(size)
    np.maximum.at(result, indices, np.sort(similarity, axis=1)[:, -K:].mean(axis=1))
    return result


def tagger_max(row, column):
    windows = row['tagger'] + ([row['tail']] if row.get('tail') else [])
    values = [w['scores'][column] for w in windows]
    if not values or not all(0 <= v <= 1 for v in values):
        raise ValueError('Invalid foley tagger score')
    return max(values)


def measure(truth, artists, short, seconds, score, tagger):
    active = seconds <= THROUGH + 1e-6
    head = active & (score >= CUTOFF)
    rules = dict(prior=active & (tagger >= .60), head=head,
                 agreement10=head & (tagger >= .10), both=head & (tagger >= AGREEMENT))
    result = {}
    for name, mask in [('all', np.ones(len(truth), bool)), ('oneShot', short), ('longer', ~short)]:
        result[name] = {key: dict(n=int(mask.sum()), positives=int((truth & mask).sum()),
                                  hitUploaders=len(set(artists[mask & truth & pred])),
                                  falseUploaders=len(set(artists[mask & ~truth & pred])),
                                  **counts(truth[mask], pred[mask])) for key, pred in rules.items()}
    return result


def eligible(metrics):
    for group, minimum, artists, recall in [('all', 8, 3, .50), ('oneShot', 3, 2, .30), ('longer', 8, 3, .30)]:
        row = metrics[group]['both']
        if row['precision'] < .70 or row['recall'] < recall or row['tp'] < minimum or row['hitUploaders'] < artists:
            return False
    return True


def fit(work, base):
    if sha(base) != LEARNED:
        raise ValueError('Use the original learned.json from 0470ead')
    train, val, x, windows, indices, totals, short, skipped = load(work, work / 'meta')
    y, truth = (np.array([item['labels'][TAG] in (1, 'present') for item in items]) for items in (train, val))
    artists = np.array([i['artist'].casefold() for i in val])
    meta = json.loads((MODEL.parent / 'tagger-model/model.json').read_text())
    column = meta['classes'].index(TAG)
    pair = encoder()['sha256'][:8] + '-' + meta['sha256']['model.onnx'][:8]
    rows = read_rows((work / 'cache').glob(f'tune-files.*.{pair}.shard-*.jsonl'))
    if rows.keys() != {i['id'] for i in val}:
        raise ValueError('Incomplete or mismatched tune tagger cache')
    seconds = np.array([rows[i['id']]['duration'] for i in val])
    if not np.all(np.isfinite(seconds) & (seconds > 0)):
        raise ValueError('Invalid validation duration')
    tagger = np.array([tagger_max(rows[i['id']], column) for i in val])
    positives = x[y]
    groups, centers = clusters(positives)
    peak = float((positives @ windows.T).max())
    if peak >= .995:
        raise ValueError('Near-duplicate foley training and validation windows')
    head = dict(group='source', label='foley', examples=encode(centers), skipBackground=[],
                cutoff=CUTOFF, centroidK=K, oneShot=True, throughSeconds=THROUGH)
    score = scores(head['examples'], windows, indices, len(val))
    metrics = measure(truth, artists, short, seconds, score, tagger)
    result = dict(train=int(y.sum()), validation=int(truth.sum()), priorThreshold=.60, cutoff=CUTOFF,
                  centroidK=K, throughSeconds=THROUGH, agreement=AGREEMENT, metrics=metrics, eligible=eligible(metrics))
    out = work / 'train-foley'
    out.mkdir(exist_ok=True)

    def save(name, value):
        (out / name).write_text(json.dumps(value, allow_nan=False, indent=2) + '\n')

    save('candidates.json', [head] if result['eligible'] else [])
    save('results.json', {'foley': result})
    frozen = hashlib.sha256(digest([i['id'] for i in train + val]).encode())
    for data in (x, windows, indices, totals, short, seconds, tagger):
        frozen.update(data.tobytes())
    save('provenance.json', dict(source=SOURCE, revision=REVISION, encoder=encoder(),
         base=json.loads(base.read_text())['revision'], baseSha256=LEARNED, targets=['foley'],
         taggerSha256=meta['sha256']['model.onnx'], featuresSha256=frozen.hexdigest(),
         train=len(train), skipped=skipped, validation=len(val), validationUploaders=len(set(artists)),
         trainUploaders=len({i['artist'].casefold() for i in train}), peakPositiveValidationCosine=peak,
         trainSetSha256=digest([(i['id'], i['artist'], i['labels']) for i in train]),
         validationSetSha256=digest([(i['id'], i['artist'], i['labels']) for i in val]),
         centroids=len(groups), clusterSizes=list(map(len, groups)), candidatesSha256=sha(out / 'candidates.json'),
         python=platform.python_version(), packages={'numpy': np.__version__}))
    print('eligible', result['eligible'], 'centroids', len(groups), 'agreement', metrics['all']['both'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--base', required=True, type=Path)
    args = parser.parse_args()
    fit(args.work, args.base)
