"""Inspect validation scores before replaying candidate policies in the app.
Uses model outputs only to suggest cutoffs. It cannot qualify a change or
read the evaluation split. Use --baseline to select an original checkout.
"""

import argparse
import json
from pathlib import Path

import numpy as np

from train import counts, cpu_rows, unit


ROOT = Path(__file__).resolve().parents[2]


def load(work, name):
    if name not in {'tune', 'valid-hit', 'valid-note', 'valid-tail', 'valid-loop', 'valid-end',
                    'valid-repeat', 'valid-solo'}:
        raise ValueError('Validation only')
    rows = cpu_rows(work, name)
    items = json.loads((work / name / (name + '.json')).read_text())['items']
    if len(items) != len(rows) or rows.keys() != {i['id'] for i in items}:
        raise ValueError('Incomplete or stale validation cache')
    for item in items:
        row = rows[item['id']]
        if row['group'] != item['artist'] or row['clapAudio'] != 'file':
            raise ValueError('Invalid validation record')
        if name in {'valid-hit', 'valid-note', 'valid-tail', 'valid-loop'}:
            # The NSynth builder masks ambiguous negatives and the backing
            # instrument. Cached features can predate a change to those masks.
            keys = {'cat:' + key.split(':', 1)[1]: key for key in row['labels']}
            row['labels'] = {keys[k]: v for k, v in item['labels'].items()}
    return [rows[item['id']] for item in items]


def screen(records, policy, heads, classes):
    # For the one-shot screen each clip has one repeat-padded CLAP window.
    # Other rows use the tagger window maxima and the separate overlap.
    raw = np.array([np.max([w['scores'] for w in r['tagger']], axis=0) for r in records])
    tail = np.array([r['tail']['scores'] if r.get('tail') else np.zeros(len(classes)) for r in records])
    # Keep the individual windows when looking at longer clips. This screen uses the raw maximum,
    # not native aggregation, minWindows, aliases, confidence tiers, or trust rules.
    windows = [(i, w['embedding']) for i, r in enumerate(records) for w in r['clap'] if w['embedding']]
    x = unit([e for _, e in windows])
    indices = np.array([i for i, _ in windows])
    seconds = np.array([r['duration'] for r in records])
    labels = sorted(set().union(*(r['labels'] for r in records)))
    for key in labels:
        label = {'effect:vinyl scratch': 'turntable', 'source:breath': 'vocal breath'}.get(key, key.split(':', 1)[1])
        y = np.array([r['labels'].get(key, -1) for r in records])
        positive = y == 1
        model = next((p for p in policy if label in p['decides']
                      or any(t['label'] == label for t in p.get('alsoDecides', []))), None)
        head = next((h for h in heads if h['label'] == label), None)
        det = model['output'] if model else 'cat:' + label
        tag = raw[:, classes.index(det)] if det in classes else None
        cl = None
        if head:
            cl = np.zeros(len(records))
            np.maximum.at(cl, indices, 1 / (1 + np.exp(-np.clip(x @ head['weights'] + head['bias'], -35, 35))))
        if tag is not None:
            column = classes.index(det)
            tail_max = np.maximum(tag, tail[:, column])
            second = np.array([sorted(w['scores'][column] for w in r['tagger'])[-2]
                               if len(r['tagger']) >= 2 else 0 for r in records])
        for bucket, mask in [('hit', seconds <= 2.25), ('sample', (seconds > 2.25) & (seconds < 10)),
                             ('medium', (seconds >= 10) & (seconds <= 30)), ('loop', seconds > 30)]:
            mask = mask & (y != -1)
            if not mask.any():
                continue
            best = {}
            def check(strategy, prediction, cutoff):
                result = counts(positive[mask], prediction[mask])
                if strategy in best and result['f1'] <= best[strategy]['f1']:
                    return
                best[strategy] = dict(result, cutoff=cutoff)

            if cl is not None:
                check('head', cl >= head['threshold'], head['threshold'])
            if tag is not None:
                cutoff = model['threshold'] if model else .5
                check('base', tag >= cutoff, cutoff)
                if bucket == 'medium':
                    check('tail', tail_max >= cutoff, cutoff)
                for cut in sorted(set([cutoff] + [i / 100 for i in range(5, 100, 5)]), reverse=True):
                    check('tagger', tag >= cut, cut)
                    if cl is not None:
                        check('agree', (cl >= head['threshold']) & (tag >= cut), cut)
                    if bucket == 'medium':
                        check('withTail', tail_max >= cut, cut)
                    if bucket == 'loop':
                        check('two', second >= cut, cut)
            yield dict(tag=key, length=bucket, positives=int(positive[mask].sum()), total=int(mask.sum()), strategies=best)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('set')
    parser.add_argument('--baseline', type=Path, default=ROOT, help='Checkout with the policies to screen')
    args = parser.parse_args()
    data = load(args.work, args.set)
    config = json.loads((args.baseline / 'src/audio/taggerPolicy.json').read_text())['tags']
    learned = json.loads((args.baseline / 'public/sound-model/learned.json').read_text())['heads']
    outputs = json.loads((args.baseline / 'public/tagger-model/model.json').read_text())['classes']
    result = list(screen(data, config, learned, outputs))
    (args.work / args.set / 'screen.json').write_text(json.dumps(result, indent=2) + '\n')
