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

from astra import (ENDINGS, ENDING_SETS, HITS, HIT_SETS, LABELS, MIXED, MODEL, MUSIC, TRANSFER, answer_bytes, check_lock, collect, digest,
                   require_public, unique_fields)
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


def targets(item, keys, sparse):
    if not sparse:
        present = truth(item)
        return {key: int(label in present) for key, label in keys.items()}
    # Mallet notes have no percussion negative, and the drum pack omits
    # ambiguous snare/clap pairs. Never infer a missing label.
    result = {}
    for key, label in keys.items():
        if 'cat:' + label in item['labels']:
            value = item['labels']['cat:' + label]
            if value not in (0, 1, 'absent', 'present'):
                raise ValueError('Invalid control annotation')
            result[key] = int(value in (1, 'present'))
    return result


def annotation_identity(items, keys, *, sparse=False):
    """Match eval-tag.ts on each known audio-only reference, including its ID and uploader."""
    rows = [[i['id'], i['artist'], sorted(targets(i, keys, sparse).items()), None] for i in items]
    return digest(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode())


def read_decisions(raw):
    decisions = json.loads(raw, object_pairs_hook=unique_fields)
    if not isinstance(decisions, dict) or any(
            not isinstance(row, list) or not all(isinstance(tag, str) for tag in row) for row in decisions.values()):
        raise ValueError('Malformed display decisions')
    return decisions


def local_labels(rows, keys):
    aliases = {'source:cymbals': 'effect:cymbal', 'source:cymbal': 'effect:cymbal',
               'source:tambourine': 'effect:tambourine'}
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


def keep_short_local(local, answers, seconds):
    """Check the separate application option using the original duration groups."""
    if local.keys() != answers.keys() or local.keys() != seconds.keys():
        raise ValueError('Unpaired inputs to the duration comparison')
    return {uid: answers[uid] if duration(seconds[uid]) == 'medium' else local[uid] for uid in local}


def by_sound(local, answers, selected):
    """Replace in-scope estimates, including when Astra answered with an empty list."""
    if local.keys() != answers.keys() or not set(selected).issubset(LABELS):
        raise ValueError('Missing or invalid inputs to the selected-label comparison')
    return {uid: set(tags).difference(selected) | set(answers[uid]).intersection(selected)
            for uid, tags in local.items()}


def count(items, seconds, predictions, keys, *, sparse=False):
    if set(predictions) != {i['id'] for i in items} or len(predictions) != len(items):
        raise ValueError('Missing, repeated or extra predictions')
    totals = {k: {part: dict.fromkeys(COUNTS, 0) for part in PARTS} for k in keys}
    groups = {}
    for item in items:
        uid = item['id']
        bucket = duration(seconds[uid])
        tags = predictions[uid]
        group = groups.setdefault(item['artist'], dict.fromkeys(['tp', 'fp', 'fn', 'negatives'], 0))
        for key, actual in targets(item, keys, sparse).items():
            predicted = keys[key] in tags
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


def input_identity(work, items, extension='.wav', *, content=None):
    """Match eval-tag-input.ts, optionally hashing the same ordered inputs without absolute paths."""
    ids = [item['id'] for item in items]
    options = dict(interpretation=dict(rowSeconds=0, fromFiles=True, ids=ids), withFast=True, tail=True)
    h = hashlib.sha256(b'eval-tag-cache-v2')
    encoded = json.dumps(options, separators=(',', ':')).encode()
    h.update(encoded)
    if content is not None:
        content.update(encoded)
    for uid in ids:
        path = work / 'audio' / (uid.split(':')[1] + extension)
        h.update(os.path.abspath(path).encode())
        file_hash = hashlib.sha256() if content is not None else None
        with path.open('rb') as f:
            while block := f.read(1024 * 1024):
                h.update(block)
                if file_hash is not None:
                    file_hash.update(block)
        if file_hash is not None:
            content.update(file_hash.digest())
    return h.hexdigest()


def browser_subset(work, items, seconds, predictions, keys):
    """Pair the same answers with the smaller production-browser spot check."""
    path = work / 'browser-set/manifest.json'
    if not path.exists():
        return None
    manifest = json.loads(path.read_text())
    stable = json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
    manifest_hash = digest(stable)
    if path.with_suffix('.sha256').read_text().strip() != manifest_hash:
        raise ValueError('Browser manifest differs from its frozen digest')
    by_id = {item['id']: item for item in items}
    subset = []
    seen = set()
    for clip in manifest['clips']:
        uid = clip['provenance']['reference'].split()[-1]
        if uid in seen:
            raise ValueError('Duplicate recording in browser subset')
        seen.add(uid)
        item = by_id[uid]
        audio = work / 'audio' / (uid.split(':')[1] + '.wav')
        expected = truth(item)
        if (clip['split'] != 'test' or digest(audio.read_bytes()) != clip['sha256']
                or abs(seconds[uid] - clip['seconds']) >= .001
                or clip['truth'] != {k: int(v in expected) for k, v in keys.items()}):
            raise ValueError('Different browser inputs or annotations')
        subset.append(item)
    scores = count(subset, seconds, {i['id']: predictions[i['id']] for i in subset}, keys)
    return dict(manifest=manifest_hash, clips=len(subset), **metrics([v['all'] for v in scores['current'].values()]))


def verdict(parts, intervals):
    """Micro F1 is the primary metric. Report uncertainty and macro F1 separately."""
    before, after = parts['all']['before'], parts['all']['after']
    change = after['f1'] - before['f1']
    bounds = intervals['difference95'].get('f1') if intervals else None
    return dict(higherMicroF1=change > 0, microF1Change=change,
                macroF1Change=after['macroF1'] - before['macroF1'],
                lower95AboveZero=bounds[0] > 0 if bounds else None)


def evaluate(work, output, runs, source, dataset='eval', selection=None):
    if not runs or len(set(runs)) != len(runs):
        raise ValueError('Provide distinct local runs')
    if dataset not in ('eval', 'transfer', 'music-clips', *HIT_SETS, *ENDING_SETS):
        raise ValueError('Unknown listening test')
    task = {'eval': MIXED, 'transfer': TRANSFER, 'music-clips': MUSIC}.get(dataset, HITS if dataset in HIT_SETS else ENDINGS)
    sparse = task in (HITS, ENDINGS, MUSIC)
    if selection is not None:
        from astra_selection import POLICY, load_selection
        if 'release' not in runs or source != 'agents' or sparse:
            raise ValueError('Use the verified release and paired 44-label recordings for selection')
        selected = load_selection(selection)
    lock = check_lock(work, task)
    require_public(lock, task)
    answers = collect(work, lock, source, task)
    manifest = json.loads((work / dataset / (dataset + '.json')).read_text())
    items = manifest['items']
    labels = manifest['tags'] if sparse else LABELS
    if not set(labels).issubset(task.labels):
        raise ValueError('Missing tag in prompt')
    predictions = {i['id']: answers[i['id']] for i in items}
    actual = input_identity(work, items, '.flac') if task is TRANSFER else input_identity(work, items)
    seconds = {v['uid']: v['seconds'] for v in lock['clips'].values()}
    summary = dict(model=MODEL, source=source, dataset=dataset, promptSha256=lock['prompt'], lockSha256=task.sha256, clips=len(items),
                   sessionClips=len(answers), paddedForDelivery=sum(task is HITS and seconds[i] < .1 for i in predictions),
                   sessions=len(lock['parts']), batchSize=lock['batchSize'],
                   sessionAnswersSha256=digest(answer_bytes(answers)),
                   answersSha256=digest(answer_bytes(predictions)), comparisons={})
    table = []
    first = None
    for run in runs:
        base = load(work, dataset, run, 'full')
        if base['inputIdentity'] != actual or base['clips'] != len(items):
            raise ValueError('Local replay used different input files')
        if first:
            compare(first, base)
        else:
            first = base
        keys = {k: k.split(':', 1)[1] for k in base['current']}
        if len(keys) != len(labels) or set(keys.values()) != set(labels):
            raise ValueError('Different label set')
        if annotation_identity(items, keys, sparse=sparse) != base['annotationIdentity']:
            raise ValueError('Different reference annotations')
        displayed = read_decisions((work / dataset / (run + '-labels.json')).read_bytes())
        local = local_labels(displayed, keys)
        verify_local(count(items, seconds, local, keys, sparse=sparse), base)
        other = count(items, seconds, predictions, keys, sparse=sparse)
        scores, rows = compare_counts(base, other)
        table.extend(dict(local=run, **row) for row in rows)
        intervals = bootstrap(base, other)
        result = verdict(scores, intervals)
        summary['comparisons'][run] = dict(
            localModels=base['models'], localPolicy=base['policyFiles'], localScope=base['scope'],
            input=base['inputIdentity'], annotations=base['annotationIdentity'],
            parts=scores, pairedBootstrap=intervals, verdict=result)
        if not sparse:
            option = count(items, seconds, keep_short_local(local, predictions, seconds), keys)
            summary['comparisons'][run]['keepUnder10Local'] = dict(
                astraClips=sum(duration(s) == 'medium' for s in seconds.values()),
                scores=compare_counts(base, option)[0]['all']['after'],
                pairedVsLocal=bootstrap(base, option), pairedVsAstra=bootstrap(other, option))
        if selection is not None and run == 'release':
            if base['policyFiles'] != POLICY:
                raise ValueError('Different release in development and evaluation')
            routed = count(items, seconds, by_sound(local, predictions, selected), keys)
            summary['bySound'] = dict(
                selectionSha256=digest(selection.read_bytes()), selected=selected,
                parts=compare_counts(base, routed)[0], pairedVsLocal=bootstrap(base, routed),
                pairedVsAstra=bootstrap(other, routed), pairedVsDuration=bootstrap(option, routed))
        print(run, scores['all']['before']['f1'], MODEL, scores['all']['after']['f1'], result)
    summary['higherMicroF1ThanEveryLocalRun'] = all(
        row['verdict']['higherMicroF1'] for row in summary['comparisons'].values())
    stem = 'astra'
    if task is MIXED:
        summary['browserSubset'] = browser_subset(work, items, seconds, predictions, keys)
    else:
        stem += '-' + dataset
    output.mkdir(exist_ok=True, parents=True)
    write_csv(output / (stem + '-tags.csv'), table)
    (output / (stem + '.json')).write_text(json.dumps(summary, indent=2) + '\n')
    return summary


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--source', choices=['agents', 'api'], default='api')
    parser.add_argument('--runs', nargs='+', default=['before', 'phase4', 'phase5'])
    parser.add_argument('--selection', type=Path, help='Separate comparison with a fixed development selection')
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--one-shots', action='store_true', help='Report instrument and drum probes separately')
    group.add_argument('--transfer', action='store_true', help='Report unused uploaders separately')
    group.add_argument('--endings', action='store_true', help='Report late-event controls separately')
    group.add_argument('--music', action='store_true', help='Report the short stem comparisons separately')
    args = parser.parse_args()
    if args.one_shots:
        sets = HIT_SETS
    elif args.endings:
        sets = ENDING_SETS
    else:
        sets = ['transfer' if args.transfer else 'music-clips' if args.music else 'eval']
    for dataset in sets:
        evaluate(args.work, args.output, args.runs, args.source, dataset, args.selection)
