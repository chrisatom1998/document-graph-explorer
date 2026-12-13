"""Compile aggregate-only tables for a set of matched runs.

Give each revision a distinct run name. Never combine controls with the original
recordings, or pool the same clip across display and scan modes. The tables
contain no titles, identifiers, embeddings, per-clip scores or uploader names.
"""
import argparse
import csv
import json
from pathlib import Path

from compare import COUNTS, PARTS, bootstrap, compare, metrics

PRIMARY = ['eval', 'tune']
CONTROLS = ['test-hit', 'test-solo', 'drum-hit', 'bass-hit', 'test-note', 'test-tail', 'test-end', 'test-insert',
            'test-phrase', 'test-loop', 'test-repeat', 'songs', 'songs-minus', 'songs-stems']
MODES = {
    'full': ('full', False, False), 'fast': ('fast', False, False),
    'reliable-only': ('full', True, False), 'with-names': ('full', False, True),
}


def load(work, dataset, run, mode):
    suffix = '' if mode == 'full' else '-' + mode
    path = work / dataset / (run + suffix + '.json')
    report = json.loads(path.read_text())
    if (report['set'] != dataset + '-files' or report['clapAudio'] != ['file']
            or (report['mode'], report['reliableOnly'], report['withNames']) != MODES[mode]):
        raise ValueError(f'Incorrect set or mode in {path}')
    if not report['complete'] or not report['clips'] or report['unscoredClips']:
        raise ValueError(f'Incomplete run in {path}')
    if sum(report['durations'][k] for k in PARTS[1:]) != report['clips']:
        raise ValueError(f'Duration totals do not match in {path}')
    for key, results in report['current'].items():
        for part in PARTS:
            counts = results[part]
            clips = report['clips'] if part == 'all' else report['durations'][part]
            if (any(type(counts[name]) is not int or counts[name] < 0 for name in COUNTS)
                    or counts['positives'] + counts['negatives'] > clips
                    or counts['positives'] != counts['tp'] + counts['fn'] or counts['fp'] > counts['negatives']):
                raise ValueError(f'Invalid counts for {key} ({part}) in {path}')
        if any(results['all'][k] != sum(results[p][k] for p in PARTS[1:]) for k in COUNTS):
            raise ValueError(f'Duration counts do not match for {key} in {path}')
    total = metrics([r['all'] for r in report['current'].values()])
    for k in ('tp', 'fp', 'fn', 'negatives'):
        if total[k] != sum(g[k] for g in report['groupCounts']):
            raise ValueError(f'Group counts do not match in {path}')
    return report


def write_csv(path, rows):
    with path.open('w', newline='') as f:
        writer = csv.DictWriter(f, list(rows[0]), lineterminator='\n')
        writer.writeheader()
        for row in rows:
            writer.writerow({k: round(v, 7) if isinstance(v, float) else v for k, v in row.items()})


def compile_runs(work, out, sets, runs, full_only=False):
    if len(runs) < 2 or len(set(runs)) != len(runs):
        raise ValueError('Expected distinct run names')
    if not sets or len(set(sets)) != len(sets):
        raise ValueError('Expected distinct sets')
    out.mkdir(parents=True, exist_ok=True)
    scores, tags, pairs, policies = [], [], [], {}
    for dataset in sets:
        modes = ['full'] if full_only else [m for m in MODES if dataset in PRIMARY or m != 'with-names']
        inputs = None
        for mode in modes:
            reports = [load(work, dataset, run, mode) for run in runs]
            base = reports[0]
            for r in reports[1:]:
                compare(base, r)
            # The with-names digest includes titles. compare() checks that exact
            # digest between revisions. Across modes also check annotation support
            # by label, duration and uploader, independent of any title.
            labels = {k: [(v[p]['positives'], v[p]['negatives']) for p in PARTS]
                      for k, v in base['current'].items()}
            groups = [(g['tp'] + g['fn'], g['negatives']) for g in base['groupCounts']]
            key = (base['inputIdentity'], base['clips'], base['durations'], labels, groups)
            if mode == 'full':
                audio_annotations = base['annotationIdentity']
            elif mode != 'with-names' and base['annotationIdentity'] != audio_annotations:
                raise ValueError(f'Different audio-only annotations across modes for {dataset}')
            if inputs is not None and key != inputs:
                raise ValueError(f'Different recordings or labels across modes for {dataset}')
            inputs = key
            pair = dict(dataset=dataset, mode=mode, clips=base['clips'], groups=len(base['groupCounts']),
                        input=base['inputIdentity'], annotations=base['annotationIdentity'], intervals={})
            for i, (run, report) in enumerate(zip(runs, reports)):
                identity = {k: report[k] for k in ['models', 'policyFiles', 'learnedRevision', 'shortClipRevision',
                                                   'taggerRevision', 'clapBackend', 'scope']}
                if policies.setdefault(run, identity) != identity:
                    raise ValueError(f'Inconsistent model or policy for {run} on {dataset}')
                if run != runs[0]:
                    pair['intervals'][run] = bootstrap(base, report)
                if i >= 2:
                    pair.setdefault('versusPrevious', {})[run] = bootstrap(reports[i - 1], report)
                for part in PARTS:
                    clips = report['clips'] if part == 'all' else report['durations'][part]
                    if not clips or (part != 'all' and clips == report['clips']):
                        continue
                    common = dict(dataset=dataset, mode=mode, part=part, clips=clips, run=run)
                    rows = {k: v[part] for k, v in report['current'].items()}
                    scores.append(dict(common, **metrics(rows.values())))
                    for tag, row in rows.items():
                        if not row['positives'] and not row['negatives']:
                            continue
                        values = metrics([row])
                        tags.append(dict(common, tag=tag, **{k: v for k, v in values.items() if k not in ['macroF1', 'measured']}))
            pairs.append(pair)
    write_csv(out / 'scores.csv', scores)
    write_csv(out / 'tags.csv', tags)
    (out / 'protocol.json').write_text(json.dumps({'versions': policies, 'comparisons': pairs}, indent=2) + '\n')
    return scores


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--sets', nargs='+', default=['eval', *CONTROLS])
    parser.add_argument('--runs', nargs='+', default=['before', 'phase4', 'phase5'])
    parser.add_argument('--full-only', action='store_true')
    args = parser.parse_args()
    counts = compile_runs(args.work, args.output, args.sets, args.runs, args.full_only)
    for row in counts:
        if row['part'] == 'all':
            print(row['dataset'], row['mode'], row['run'], row['tp'], row['fp'], row['fn'], row['f1'])
