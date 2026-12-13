"""Compare blind Astra listening to complete local audio-only runs.

Reconstruct the local score from per-file display decisions and require
every individual tag count, duration bucket and uploader group to match
the recorded benchmark. This checks the challenger and local scorer really
use the same targets. Export aggregates only.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path

from astra import LABELS, MODEL, PUBLIC_LOCK_SHA256, check_lock, collect, digest, require_public
from compare import COUNTS, PARTS, bootstrap, compare, compare_counts, metrics
from report import load, write_csv

# FSD50K annotations include multiple names for some display labels.
MERGES = {
    'guitar': ('acoustic guitar', 'electric guitar'),
    'vinyl scratch': ('turntable',),
    'breath': ('vocal gasp', 'vocal breath'),
}


def truth(item):
    labels = item['labels']
    result = set()
    for key in LABELS:
        values = [labels['cat:' + t] for t in (key, *MERGES.get(key, ()))]
        if any(v not in ['present', 'absent', 1, 0] for v in values):
            raise ValueError('Incomplete annotations')
        if 'present' in values or 1 in values:
            result.add(key)
    return result


def local_labels(rows, keys):
    aliases = {'source:cymbals': 'effect:cymbal'}
    return {uid: {keys[aliases.get(k, k)] for k in labels if aliases.get(k, k) in keys}
            for uid, labels in rows.items()}


def duration(seconds):
    if seconds <= 2.25:
        return 'oneShots'
    if seconds < 10:
        return 'shortSamples'
    if seconds <= 30:
        return 'medium'
    return 'longSamples' if seconds <= 60 else 'songs'


def count(items, seconds, predictions, keys):
    if set(predictions) != {i['id'] for i in items} or len(predictions) != len(items):
        raise ValueError('Missing, repeated or extra predictions')
    totals = {k: {part: dict.fromkeys(COUNTS, 0) for part in PARTS} for k in keys}
    groups = {}
    for item in items:
        uid = item['id']
        bucket, targets = duration(seconds[uid]), truth(item)
        tags = predictions[uid]
        group = groups.setdefault(item['artist'], dict.fromkeys(['tp', 'fp', 'fn', 'negatives'], 0))
        for key, label in keys.items():
            actual = label in targets
            predicted = label in tags
            event = ('tp' if predicted else 'fn') if actual else ('fp' if predicted else None)
            for c in (totals[key]['all'], totals[key][bucket], group):
                if event:
                    c[event] += 1
                if not actual:
                    c['negatives'] += 1
                elif c is not group:
                    c['positives'] += 1
    return dict(current=totals, groupCounts=list(groups.values()))


def verify_local(counts, recorded):
    if (counts['groupCounts'] != recorded['groupCounts']
            or any(row[part][k] != recorded['current'][key][part][k]
                   for key, row in counts['current'].items() for part in PARTS for k in COUNTS)):
        raise ValueError('Local decisions do not reproduce the benchmark')


def input_identity(work, items):
    """Match eval-tag-input.ts for the file-based replay.sh protocol, including paths."""
    ids = [item['id'] for item in items]
    options = dict(interpretation=dict(rowSeconds=0, fromFiles=True, ids=ids), withFast=True, tail=True)
    h = hashlib.sha256(b'eval-tag-cache-v2')
    h.update(json.dumps(options, separators=(',', ':')).encode())
    for uid in ids:
        path = work / 'audio' / (uid.split(':')[1] + '.wav')
        h.update(os.path.abspath(path).encode())
        with path.open('rb') as f:
            while block := f.read(1024 * 1024):
                h.update(block)
    return h.hexdigest()


def browser_subset(work, items, seconds, predictions, keys):
    """Pair the same answers with the smaller production-browser spot check."""
    path = work / 'browser-set/manifest.json'
    if not path.exists():
        return None
    by_id = {item['id']: item for item in items}
    subset = []
    for clip in json.loads(path.read_text())['clips']:
        uid = clip['provenance']['reference'].split()[-1]
        item = by_id[uid]
        audio = work / 'audio' / (uid.split(':')[1] + '.wav')
        expected = truth(item)
        if (clip['split'] != 'test' or digest(audio.read_bytes()) != clip['sha256']
                or abs(seconds[uid] - clip['seconds']) >= .001
                or clip['truth'] != {k: int(v in expected) for k, v in keys.items()}):
            raise ValueError('Different browser inputs or annotations')
        subset.append(item)
    scores = count(subset, seconds, {i['id']: predictions[i['id']] for i in subset}, keys)
    return dict(clips=len(subset), **metrics([v['all'] for v in scores['current'].values()]))


def evaluate(work, output, runs, source):
    lock = check_lock(work)
    require_public(lock)
    predictions = collect(work, lock, source)
    items = json.loads((work / 'eval/eval.json').read_text())['items']
    actual = input_identity(work, items)
    seconds = {v['uid']: v['seconds'] for v in lock['clips'].values()}
    summary = dict(model=MODEL, source=source, promptSha256=lock['prompt'], lockSha256=PUBLIC_LOCK_SHA256, clips=len(items),
                   sessions=len(lock['parts']), batchSize=lock['batchSize'],
                   answersSha256=digest(json.dumps(predictions, sort_keys=True).encode()), comparisons={})
    table = []
    first = None
    for run in runs:
        base = load(work, 'eval', run, 'full')
        if base['inputIdentity'] != actual:
            raise ValueError('Local replay used different input files')
        if first:
            compare(first, base)
        else:
            first = base
        keys = {k: k.split(':', 1)[1] for k in base['current']}
        if len(keys) != len(LABELS) or set(keys.values()) != set(LABELS):
            raise ValueError('Different label set')
        displayed = json.loads((work / 'eval' / (run + '-labels.json')).read_text())
        verify_local(count(items, seconds, local_labels(displayed, keys), keys), base)
        other = count(items, seconds, predictions, keys)
        scores, rows = compare_counts(base, other)
        table.extend(dict(local=run, **row) for row in rows)
        summary['comparisons'][run] = dict(
            localModels=base['models'], localPolicy=base['policyFiles'], localScope=base['scope'],
            input=base['inputIdentity'], annotations=base['annotationIdentity'],
            parts=scores, pairedBootstrap=bootstrap(base, other))
        print(run, scores['all']['before']['f1'], MODEL, scores['all']['after']['f1'])
    summary['browserSubset'] = browser_subset(work, items, seconds, predictions, keys)
    output.mkdir(exist_ok=True, parents=True)
    write_csv(output / 'astra-tags.csv', table)
    (output / 'astra.json').write_text(json.dumps(summary, indent=2) + '\n')
    return summary


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--source', choices=['agents', 'api'], default='api')
    parser.add_argument('--runs', nargs='+', default=['before', 'phase4', 'phase5'])
    args = parser.parse_args()
    evaluate(args.work, args.output, args.runs, args.source)
