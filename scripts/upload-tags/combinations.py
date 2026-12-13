"""Measure exact matches and recovery of co-occurring FSD50K display labels.

Run after replay.sh for each revision. Optional --source agents or api reads
sealed listening answers locally. No per-clip decisions leave the work tree.
"""
import argparse
import json
from pathlib import Path

from astra import (LABELS, MODEL, anonymous_wav, check_lock, collect, digest,
                   manifest, require_public, unique_fields)
from compare import compare, metrics, ratio
from compare_astra import count, input_identity, local_labels, truth, verify_local
from report import load

# Conservative sensitivity check. A single kick can be labelled kick, drums
# and percussion. These families only select a subset of the multiple-label
# clips. Scoring still requires each individual label, including the parents.
FAMILIES = {
    'percussion': ['drums', 'percussion', 'kick', 'snare', 'hi-hat', 'cymbal', 'crash cymbal',
                   'tabla', 'tambourine', 'cowbell', 'gong', 'bell', 'glockenspiel', 'mallet instrument'],
    'vocal': ['voice', 'spoken phrase', 'whisper', 'vocal laugh', 'vocal scream', 'vocal shout',
              'crowd ambience', 'breath'],
    'weather/water': ['environmental sound', 'water ambience', 'rain ambience', 'wind ambience'],
    'animal': ['bird ambience', 'animal sound'],
    'guitar': ['guitar', 'bass guitar'],
}
FAMILY = {tag: name for name, tags in FAMILIES.items() for tag in tags}


def annotation_identity(items, keys):
    """Match eval-tag.ts audio-only digests on the fixed FSD50K label vocabulary."""
    rows = []
    for item in items:
        labels = truth(item)
        values = [[k, int(tag in labels)] for k, tag in sorted(keys.items())]
        rows.append([item['id'], item['artist'], values, None])
    return digest(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode())


def summarize(items, seconds, keys, predictions, recorded=None):
    """All rates are fractions. Recovery denominators exclude clips without mapped positives."""
    full = count(items, seconds, predictions, keys)
    if recorded is not None:
        verify_local(full, recorded)
    expected = {row['id']: truth(row) for row in items}
    shown = {uid: set(tags) for uid, tags in predictions.items()}
    groups = {
        'all': lambda tags: True,
        'none': lambda tags: not tags,
        'single': lambda tags: len(tags) == 1,
        'multiple': lambda tags: len(tags) >= 2,
        'multipleFamilies': lambda tags: len({FAMILY.get(t, t) for t in tags}) >= 2,
    }
    result = {}
    for name, include in groups.items():
        subset = [item for item in items if include(expected[item['id']])]
        ids = [item['id'] for item in subset]
        positives = [uid for uid in ids if expected[uid]]
        any_hit = sum(bool(expected[i] & shown[i]) for i in positives)
        recovered = sum(expected[i] <= shown[i] for i in positives)
        exact = sum(expected[i] == shown[i] for i in ids)
        extras = sum(bool(shown[i] - expected[i]) for i in ids)
        counts = full if name == 'all' else count(subset, seconds, {i: shown[i] for i in ids}, keys)
        result[name] = dict(
            clips=len(ids), positiveClips=len(positives),
            atLeastOne=any_hit, atLeastOneRate=ratio(any_hit, len(positives)),
            recoveredAll=recovered, recoveredAllRate=ratio(recovered, len(positives)),
            exact=exact, exactRate=ratio(exact, len(ids)),
            withExtraTags=extras, withExtraTagsRate=ratio(extras, len(ids)),
            labels=metrics([row['all'] for row in counts['current'].values()]))
    return result


def evaluate(work, output, runs, source=None):
    if not runs or len(set(runs)) != len(runs) or MODEL in runs:
        raise ValueError('Provide distinct local run names')
    items = json.loads((work / 'eval/eval.json').read_text())['items']
    if source:
        lock = check_lock(work)
        require_public(lock)
        answers = collect(work, lock, source)
        seconds = {v['uid']: v['seconds'] for v in lock['clips'].values()}
    else:
        seconds = {uid: anonymous_wav(work / 'audio' / (uid.split(':')[1] + '.wav'))[1]
                   for uid in manifest(work)}
    identity = input_identity(work, items)
    result = dict(dataset='eval', mode='full', input=identity, labels=len(LABELS), families=FAMILIES, runs={},
                  note='Only the measured vocabulary counts. Recovery requires positive clips. Exact matches '
                       'and extras include all clips in each group. multipleFamilies is a subset of multiple. '
                       'Unlisted tags form single families. Distinct sources cannot be inferred from labels.')
    first = None
    for run in runs:
        report = load(work, 'eval', run, 'full')
        if report['inputIdentity'] != identity or report['clips'] != len(items):
            raise ValueError('Different input recordings')
        if first is None:
            first = report
            result.update(annotations=report['annotationIdentity'], localScope=report['scope'])
            keys = {k: k.split(':', 1)[1] for k in report['current']}
            if len(keys) != len(LABELS) or set(keys.values()) != set(LABELS):
                raise ValueError('Different label set')
            if annotation_identity(items, keys) != report['annotationIdentity']:
                raise ValueError('Different reference annotations')
        else:
            compare(first, report)
        raw = (work / 'eval' / (run + '-labels.json')).read_bytes()
        decisions = json.loads(raw, object_pairs_hook=unique_fields)
        if not isinstance(decisions, dict) or any(
                not isinstance(row, list) or not all(isinstance(tag, str) for tag in row) for row in decisions.values()):
            raise ValueError('Malformed display decisions')
        shown = local_labels(decisions, keys)
        result['runs'][run] = dict(policy=report['policyFiles'], decisionsSha256=digest(raw),
                                   parts=summarize(items, seconds, keys, shown, report))
    if source:
        result['runs'][MODEL] = dict(source=source, promptSha256=lock['prompt'],
                                     answersSha256=digest(json.dumps(answers, sort_keys=True).encode()),
                                     parts=summarize(items, seconds, keys, answers))
    output.mkdir(parents=True, exist_ok=True)
    (output / 'combinations.json').write_text(json.dumps(result, indent=2) + '\n')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--runs', nargs='+', default=['before', 'phase4', 'phase5'])
    parser.add_argument('--source', choices=['agents', 'api'])
    args = parser.parse_args()
    for run, data in evaluate(args.work, args.output, args.runs, args.source)['runs'].items():
        for name, part in data['parts'].items():
            print(run, name, part['clips'], 'clips', part['recoveredAll'], 'recovered all',
                  part['exact'], 'exact', part['withExtraTags'], 'with extras', 'F1', part['labels']['f1'])
