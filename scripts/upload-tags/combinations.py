"""Measure exact matches and recovery of co-occurring FSD50K display labels.

Run after replay.sh for each revision. Optional --source agents or api reads
sealed listening answers locally. No per-clip decisions leave the work tree.
"""
import argparse
import json
from pathlib import Path

from astra import LABELS, MIXED, MODEL, TRANSFER, answer_bytes, check_lock, collect, digest, listening_audio, manifest, require_public
from astra_selection import POLICY, load_selection
from compare import compare, metrics, ratio
from compare_astra import (annotation_identity, by_sound, count, input_identity, keep_short_local,
                           local_labels, read_decisions, truth, verify_local)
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


def evaluate(work, output, runs, source=None, *, transfer=False, selection=None):
    if not runs or len(set(runs)) != len(runs) or set(runs).intersection([MODEL, 'bySound', 'keepUnder10Local']):
        raise ValueError('Provide distinct local run names')
    if selection and (source != 'agents' or 'release' not in runs):
        raise ValueError('Expected release and sealed answers for the combined methods')
    task, dataset = (TRANSFER, 'transfer') if transfer else (MIXED, 'eval')
    items = json.loads((work / dataset / (dataset + '.json')).read_text())['items']
    if source:
        lock = check_lock(work, task)
        require_public(lock, task)
        answers = collect(work, lock, source, task)
        seconds = {v['uid']: v['seconds'] for v in lock['clips'].values()}
    else:
        seconds = {uid: listening_audio(work, uid, task)[1] for uid in manifest(work, task)}
    identity = input_identity(work, items, '.flac' if transfer else '.wav')
    result = dict(dataset=dataset, mode='full', input=identity, labels=len(LABELS), families=FAMILIES, runs={},
                  note='Only the measured vocabulary counts. Recovery requires positive clips. Exact matches '
                       'and extras include all clips in each group. multipleFamilies is a subset of multiple. '
                       'Unlisted tags form single families. Distinct sources cannot be inferred from labels.')
    first = None
    for run in runs:
        report = load(work, dataset, run, 'full')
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
        raw = (work / dataset / (run + '-labels.json')).read_bytes()
        decisions = read_decisions(raw)
        shown = local_labels(decisions, keys)
        result['runs'][run] = dict(policy=report['policyFiles'], decisionsSha256=digest(raw),
                                   parts=summarize(items, seconds, keys, shown, report))
        if selection and run == 'release':
            if report['policyFiles'] != POLICY:
                raise ValueError('Different release from the development run')
            selected = load_selection(selection)
            combined = dict(bySound=by_sound(shown, answers, selected),
                            keepUnder10Local=keep_short_local(shown, answers, seconds))
            result.update(selected=selected, selectionSha256=digest(selection.read_bytes()))
            for name, predictions in combined.items():
                result['runs'][name] = dict(parts=summarize(items, seconds, keys, predictions))
    if source:
        result['runs'][MODEL] = dict(source=source, promptSha256=lock['prompt'],
                                     answersSha256=digest(answer_bytes(answers)),
                                     parts=summarize(items, seconds, keys, answers))
    output.mkdir(parents=True, exist_ok=True)
    name = 'combinations-transfer.json' if transfer else 'combinations.json'
    (output / name).write_text(json.dumps(result, indent=2) + '\n')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--runs', nargs='+', default=['before', 'phase4', 'phase5'])
    parser.add_argument('--source', choices=['agents', 'api'])
    parser.add_argument('--transfer', action='store_true')
    parser.add_argument('--selection', type=Path)
    args = parser.parse_args()
    report = evaluate(args.work, args.output, args.runs, args.source, transfer=args.transfer, selection=args.selection)
    for run, data in report['runs'].items():
        for name, part in data['parts'].items():
            print(run, name, part['clips'], 'clips', part['recoveredAll'], 'recovered all',
                  part['exact'], 'exact', part['withExtraTags'], 'with extras', 'F1', part['labels']['f1'])
