"""After freezing, compare individual CLAP classifiers on their held-out inputs.

python scripts/upload-tags/check_heads.py WORK ORIGINAL_SOUND_MODEL_DIR OUTPUT_DIR

Uses the full audio-only before replay and its CPU cache. No fitting, tagger,
other heads, listener feedback, or display rules. An absent or disabled head
produces no predictions. Blank ratios have zero denominators. On mixed rows
the main cutoff and tier describe longer clips, with one-shot routing separate.
"""
import argparse
import json
from pathlib import Path

import numpy as np

import foley_training as foley
from assemble import LEARNED, SELECTION, SHORT, sha
from compare import metrics
from compare_astra import annotation_identity, targets
from report import load, write_csv
from short_instruments import check_model, features
from train import MODEL, SHORT_CLIP_SECONDS, display_key, encoder, read_rows, scores, target_group, unit


def inputs(work, dataset):
    report = load(work, dataset, 'before', 'full')
    items = json.loads((work / dataset / (dataset + '.json')).read_text())['items']
    keys = {k: k.split(':', 1)[1] for k in report['current']}
    sparse = dataset == 'test-hit'
    if (report['clapBackend'] != 'cpu' or report['models']['clap'] != encoder()['sha256']
            or report['clips'] != len(items) or len(items) != (502 if sparse else 1402)
            or annotation_identity(items, keys, sparse=sparse) != report['annotationIdentity']):
        raise ValueError('Unexpected evaluation inputs')
    suffix = '-'.join(report['models'][k][:8] for k in ('clap', 'tagger'))
    cache = read_rows((work / 'cache').glob(f"{dataset}-files.{report['inputIdentity']}.{suffix}.*.jsonl"))
    if len(cache) != len(items) or cache.keys() != {i['id'] for i in items}:
        raise ValueError('Missing or stale evaluation cache')
    rows = [cache[item['id']] for item in items]
    for item, row in zip(items, rows):
        if row['clapAudio'] != 'file' or row['group'] != item['artist']:
            raise ValueError('Mismatched clip or uploader')
        row['labels'] = targets(item, keys, sparse)
    return rows


def windows(rows, short):
    vectors, indices, scheduled, shots = [], [], [], []
    for i, row in enumerate(rows):
        seconds = row['duration']
        if not 0 < seconds <= (SHORT_CLIP_SECONDS if short else 30):
            raise ValueError('Outside the evaluation duration range')
        last = max(0, seconds - 10)
        starts = [min(j * 5, last) for j in range(int(np.ceil(last / 5)) + 1)]
        scheduled.append(len(starts))
        shots.append(seconds <= SHORT_CLIP_SECONDS)
        for start, w in zip(starts, row['clap'], strict=True):
            if w['start'] != start or w['end'] != min(seconds, start + 10):
                raise ValueError('Incorrect full-scan CLAP window')
            if w['embedding'] is not None:
                vectors.append(w['embedding'])
                indices.append(i)
    return vectors, np.array(indices, dtype=int), np.array(scheduled), np.array(shots)


def tier(head):
    return ('maybe' if head.get('maybe') else 'normal') if head else 'off'


def measure(head, short, x, indices, scheduled, shots):
    def fires(h):
        if not h:
            return np.zeros(len(shots), dtype=bool)
        if 'centroidK' in h:
            if short or (h['label'], h['centroidK'], h['threshold'], h['throughSeconds']) != (
                    'foley', foley.K, foley.CUTOFF, foley.THROUGH):
                raise ValueError('Unexpected centroid bank')
            return foley.scores(h['examples'], x, indices, len(shots)) >= h['threshold']
        if (len(h['weights']) != 512 or not np.isfinite(h['weights']).all()
                or not np.isfinite(h['bias']) or not .5 <= h['threshold'] <= 1
                or (h['group'], h['label']) != (head['group'], head['label'])):
            raise ValueError('Invalid classifier or fallback')
        return scores(h, x, indices, len(shots), scheduled) >= h['threshold']

    # Same choice as learnedHeadsForDuration followed by oneShotClipScores.
    direct = head and (short or head.get('oneShot'))
    prior = (head or {}).get('longTrack')
    hit = head if direct else prior if prior and prior.get('oneShot') else None
    route = 'direct' if direct else 'prior' if hit else 'off'
    pred = fires(head)
    if not direct:
        pred[shots] = fires(hit)[shots]
    return pred, hit, route


def evaluate(work, base, candidate, selection):
    for kind, dataset, filename, original in [('learned', 'eval', 'learned.json', LEARNED),
                                              ('short', 'test-hit', 'short-clip.json', SHORT)]:
        labels = [t for t in selection[kind] if t != 'synthesizer' or kind == 'short']
        centroids = selection.get('centroids', []) if kind == 'learned' else []
        labels.extend(centroids)
        if len(set(labels)) != len(labels):
            raise ValueError('Duplicate selection')
        if not labels:
            continue
        short = kind == 'short'
        rows = inputs(work, dataset)
        vectors, indices, scheduled, shots = windows(rows, short)
        for run, folder in [('before', base), ('candidate', candidate)]:
            path = folder / filename
            digest = sha(path)
            if digest != (original if run == 'before' else json.loads((folder / 'manifest.json').read_text())['sha256'][filename]):
                raise ValueError('Unexpected classifier file')
            model = json.loads(path.read_text())
            if short:
                check_model(model)
            elif model['encoder'] != encoder()['id']:
                raise ValueError('Incompatible CLAP model')
            x = features(vectors, model) if short else unit(vectors, require_nonzero=True)
            heads = {h['label']: h for h in model['heads']}
            if len(heads) != len(model['heads']):
                raise ValueError('Duplicate classifier')
            for bank in model.get('neighbours', {}).get('heads', []):
                if bank['label'] in centroids:
                    if bank['label'] in heads or 'centroidK' not in bank:
                        raise ValueError('Duplicate or incompatible centroid classifier')
                    heads[bank['label']] = dict(bank, threshold=bank['cutoff'])
            for label in labels:
                key, head = display_key(label), heads.get(label)
                if (not head and run == 'candidate') or (head and head['group'] != target_group(label)):
                    raise ValueError('Missing or mismatched classifier for ' + label)
                actual = np.array([row['labels'][key] for row in rows], dtype=bool)
                pred, hit, route = measure(head, short, x, indices, scheduled, shots)
                parts = {'all': np.ones(len(rows), dtype=bool)}
                if not short:
                    parts.update(oneShots=shots, longer=~shots)
                for part, mask in parts.items():
                    y, p = actual[mask], pred[mask]
                    effective = hit if part == 'oneShots' else head
                    counts = dict(tp=int((y & p).sum()), fp=int((~y & p).sum()), fn=int((y & ~p).sum()),
                                  positives=int(y.sum()), negatives=int((~y).sum()))
                    result = metrics([counts])
                    yield dict(dataset=dataset, kind='centroids' if label in centroids else kind, label=label,
                               tag=key, run=run, part=part, clips=len(y),
                               tier=tier(effective), threshold=(effective or {}).get('threshold'),
                               minWindows=effective.get('minWindows', 1) if effective else None,
                               minScheduled=int(scheduled[mask].min()), maxScheduled=int(scheduled[mask].max()),
                               oneShotRoute=route, oneShotTier=tier(hit), oneShotThreshold=(hit or {}).get('threshold'),
                               **counts, **{k: result[k] for k in ('precision', 'recall', 'f1', 'falseAlarmRate')},
                               modelSha256=digest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['work', 'base', 'output']:
        parser.add_argument(name, type=Path)
    parser.add_argument('--candidate', type=Path, default=MODEL)
    parser.add_argument('--selection', type=Path, default=SELECTION)
    args = parser.parse_args()
    results = list(evaluate(args.work, args.base, args.candidate, json.loads(args.selection.read_text())))
    if not results:
        parser.error('No evaluable classifier selected')
    args.output.mkdir(exist_ok=True, parents=True)
    write_csv(args.output / 'heads.csv', results)
