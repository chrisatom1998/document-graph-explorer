"""Compare complete eval-tag.ts reports on the same files without exposing filenames."""

import argparse
import csv
import json
from pathlib import Path

import numpy as np

PARTS = ['all', 'oneShots', 'shortSamples', 'medium', 'longSamples', 'songs']
COUNTS = ['tp', 'fp', 'fn', 'positives', 'negatives']


def ratio(a, b):
    return a / b if b else None


def metrics(rows):
    total = {k: sum(r[k] for r in rows) for k in COUNTS}
    tp, fp, fn = total['tp'], total['fp'], total['fn']
    f1s = [2 * r['tp'] / (2 * r['tp'] + r['fp'] + r['fn']) for r in rows if r['positives']]
    return dict(total, precision=ratio(tp, tp + fp), recall=ratio(tp, tp + fn),
                falseAlarmRate=ratio(fp, total['negatives']), f1=ratio(2 * tp, 2 * tp + fp + fn),
                macroF1=ratio(sum(f1s), len(f1s)), measured=len(f1s))


def bootstrap(a, b, draws=2000):
    """Paired resampling by uploader/artist, not by tag. Return absolute score changes."""
    groups = [report['groupCounts'] for report in (a, b)]
    if not groups[0] or len(groups[0]) != len(groups[1]):
        raise ValueError('Missing or unmatched groups')
    # Correlated source controls with very few groups do not support a useful interval.
    if len(groups[0]) < 20:
        return None
    totals = np.array([[[g[k] for k in ('tp', 'fp', 'fn', 'negatives')] for g in rows] for rows in groups])
    supports = totals[:, :, 0] + totals[:, :, 2]
    if not np.array_equal(supports[0], supports[1]) or not np.array_equal(totals[0, :, 3], totals[1, :, 3]):
        raise ValueError('Mismatched group annotations')
    rng = np.random.default_rng(1729)
    n = len(groups[0])
    counts = np.empty((2, draws, 4))
    for start in range(0, draws, 100):
        indices = rng.integers(n, size=(min(100, draws - start), n))
        counts[:, start:start + len(indices)] = totals[:, indices].sum(axis=2)
    tp, fp, fn, negatives = np.moveaxis(counts, 2, 0)
    changes = {}
    for name, num, denom in [('precision', tp, tp + fp), ('recall', tp, tp + fn),
                             ('f1', 2 * tp, 2 * tp + fp + fn), ('falseAlarmRate', fp, negatives)]:
        if np.all(denom > 0):
            before, after = num / denom
            changes[name] = np.quantile(after - before, [.025, .975]).tolist()
    return {'groups': n, 'draws': draws, 'seed': 1729, 'difference95': changes}


def compare(a, b):
    if not a['complete'] or not b['complete'] or not a['clips']:
        raise ValueError('Require two complete, nonempty runs')
    for key in ['inputIdentity', 'annotationIdentity', 'clips', 'mode', 'clapBackend', 'scope',
                'reliableOnly', 'withNames', 'models', 'durations']:
        if a[key] != b[key]:
            raise ValueError('Reports differ in ' + key)
    return compare_counts(a, b)


def compare_counts(a, b):
    """Aggregate two aligned tables after the caller validates the matched inputs."""
    if not a['current'] or a['current'].keys() != b['current'].keys():
        raise ValueError('Tag sets differ')
    summary, tags = {}, []
    for part in PARTS:
        all_rows = [[report['current'][tag][part] for tag in a['current']] for report in (a, b)]
        before, after = (metrics(rows) for rows in all_rows)
        if not before['positives'] and not before['negatives']:
            continue
        summary[part] = {'before': before, 'after': after}
        for tag, x, y in zip(a['current'], *all_rows):
            if (x['positives'], x['negatives']) != (y['positives'], y['negatives']):
                raise ValueError('Annotations differ for ' + tag)
            row = {'part': part, 'tag': tag, 'positives': x['positives'], 'negatives': x['negatives']}
            for label, data in [('before', x), ('after', y)]:
                results = metrics([data])
                for k in ['tp', 'fp', 'fn', 'precision', 'recall', 'f1', 'falseAlarmRate']:
                    val = results[k]
                    row[label + '_' + k] = round(val, 6) if val is not None else ''
            tags.append(row)
    return summary, tags


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    a, b = [json.loads(p.read_text()) for p in [args.before, args.after]]
    summary, tags = compare(a, b)
    args.output.mkdir(parents=True, exist_ok=True)
    report = {k: a[k] for k in ['set', 'clips', 'durations', 'mode', 'scope', 'clapBackend', 'models',
                                           'inputIdentity', 'annotationIdentity']}
    for name, data in [('before', a), ('after', b)]:
        report[name] = {k: data[k] for k in ['reliableOnly', 'withNames', 'taggerRevision', 'policyFiles']}
    report['parts'] = summary
    report['pairedBootstrap'] = bootstrap(a, b)
    (args.output / 'summary.json').write_text(json.dumps(report, indent=2) + '\n')
    with (args.output / 'per-tag.csv').open('w', newline='') as f:
        writer = csv.DictWriter(f, list(tags[0]), lineterminator='\n')
        writer.writeheader()
        writer.writerows(tags)
    for part, sides in summary.items():
        print(part, *(f"{s}: {m['tp']} TP, {m['fp']} FP, {m['fn']} FN, F1 {m['f1']}, macro {m['macroF1']}"
                      for s, m in sides.items()))


if __name__ == '__main__':
    main()
