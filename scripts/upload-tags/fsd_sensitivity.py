"""Recheck 61 FSD50K labels using additional published positive mappings.

    python scripts/upload-tags/fsd_sensitivity.py OUTPUT --work WORK
    python scripts/upload-tags/fsd_sensitivity.py OUTPUT --verify

The two CPU replays and sealed blind judgments stay fixed. Change only known
negatives supported by fsd50k_extra or an explicit picker parent. Do not fill
unknowns, resample recordings, select a model or update the frozen results.
Only aggregate counts and digests are public. Neither step reads audio.
"""
import argparse
from collections import Counter
import csv
import json
from pathlib import Path

from astra import AGENT_SHA256, digest
from catalog_listen import PROMPT, REFERENCES, REPEATS, canonical, load
from catalog_references import FSD_CSV, fsd_classes, labels_for, picker_keys
from catalog_score import (ARCHIVE, INCUMBENT, combine, count, inventory_keys, picker_aliases,
                           prior, read_answers, summarize)
from verify_astra import SCOPE, exact_f1, require
from verify_catalog import check_table, parse_counts, recover

SIZES = {'eval': 1402, 'transfer': 1193}
ARMS = ('before', 'release', 'incumbent', 'catalog')
# Digest of the canonical aggregate. Verification also checks its arithmetic
# and source identities against the independent catalog files.
SEAL = '0cde43f55277f390786e3e25ff1c77a62e20acab3553b15fedf27ae95c199074'


def augment(rows, classes, inventory, *, part='eval'):
    """Return copied rows, counts of 0 -> 1 changes and affected recordings.

    Accept sparse FSD50K rows from either the replay or a browser subset.
    Extra negative labels cannot turn an unknown into an absence or undo a
    positive. Only the additional mappings can imply a new parent.
    """
    require(part in ('dev', 'eval'), 'Invalid FSD50K partition')
    picker = picker_keys(inventory)
    parents = {key: rule['parent'] for rule in inventory['umbrellas'] for key in rule['children']}
    updated, changes, clips = [], Counter(), 0
    for row in rows:
        prefix, _, number = row['id'].partition(':')
        require(prefix == 'fsd50k-' + part and number in classes, 'Wrong FSD50K source')
        extra = labels_for(classes[number])
        positive = {picker[tag.removeprefix('cat:')] for tag, value in extra.items() if value}
        implied = {parents[key] for key in positive if key in parents}
        truth = row['labels'].copy()
        added = {key for key in positive | implied if truth.get(key) == 0}
        truth.update(dict.fromkeys(added, 1))
        changes.update(added)
        clips += bool(added)
        updated.append(dict(row, labels=truth))
    return updated, changes, clips


def public_inputs(archive=ARCHIVE):
    """Bind the replay and both prompts to the published, per-label counts."""
    results = load(archive / 'results.json')
    refs = load(archive / 'references.json')
    inventory = load(archive / 'inventory.json')
    answers = load(archive / 'answers.json')
    require(refs['itemsFileSha256'] == REFERENCES and results['labels'] == sorted(INCUMBENT),
            'Changed catalog references or optional labels')
    cohorts = {name: results['cohorts'][name] for name in SIZES}
    with (archive / 'tags.csv').open(newline='') as source:
        lines = (r for r in csv.DictReader(source) if r['dataset'] in cohorts)
        rows = parse_counts(lines, cohorts, {t['key'] for t in inventory['labels']})
    inputs = dict(scope=SCOPE, referencesSha256=REFERENCES, fsdCsvSha256=FSD_CSV['eval'],
                  inventorySha256=digest(canonical(inventory)), promptSha256=PROMPT,
                  optionalLabels=sorted(INCUMBENT), cohorts={})
    baseline = {}
    for name, size in SIZES.items():
        info, reference = cohorts[name], refs['datasets'][name]
        require(info['split'] == 'test' and info['clips'] == reference['clips'] == size
                and len(reference['byLabel']) == 61, 'Wrong test scope')
        data = [r for r in rows if r['dataset'] == name]
        require({r['key']: dict(positive=r['positives'], negative=r['negatives']) for r in data}
                == reference['byLabel'], 'Different FSD50K support')
        tables = {arm: recover(data, arm) for arm in ARMS}
        scores = {arm: info['scores'][arm] for arm in ARMS}
        check_table(scores, tables)
        baseline[name] = (tables, scores)
        inputs['cohorts'][name] = dict(localSha256=results['fingerprints'][name]['displaySha256'],
                                       narrowAnswersSha256=AGENT_SHA256[REPEATS[name].folder],
                                       catalogAnswersSha256=answers[name])
    return inputs, baseline


def decisions(work, name, ids, inventory, keys, seals):
    aliases, allowed = picker_aliases(inventory), set(keys.values())
    outputs = {}
    for arm in ('before', 'release'):
        raw = load(work / name / (arm + '-labels.json'))
        require(digest(canonical(raw)) == seals['localSha256'][arm], 'Different local decisions')
        outputs[arm] = {uid: {aliases.get(tag, tag) for tag in tags} & allowed for uid, tags in raw.items()}
    narrow = prior(work, name, keys, ids)
    outputs['incumbent'] = {uid: combine(tags, narrow[uid], INCUMBENT)
                            for uid, tags in outputs['release'].items()}
    outputs['catalog'] = read_answers(work, name, keys)
    return outputs


def score(counts):
    values = {k: counts[k] for k in ('tp', 'fp', 'fn')}
    f1 = exact_f1(values) if any(values.values()) else None
    return dict(**values, exactF1=str(f1) if f1 is not None else None, f1=float(f1) if f1 is not None else None)


def pair(before, after):
    return dict(frozen=score(before), alternative=score(after))


def report(work):
    inputs, baseline = public_inputs()
    inventory, keys = inventory_keys(work)
    require(digest(canonical(inventory)) == inputs['inventorySha256'], 'Different picker')
    classes = fsd_classes(work, 'eval')
    items = load(work / 'catalog-references/items.json', REFERENCES)
    cohorts = {}
    for name, size in SIZES.items():
        rows = [r for r in items if r['dataset'] == name]
        ids = {r['id'] for r in rows}
        require(len(rows) == len(ids) == size and all(r['split'] == 'test' and not r['localOnly'] for r in rows),
                'Wrong recording set')
        updated, tally, changed = augment(rows, classes, inventory)
        known = sum(len(r['labels']) for r in rows)
        changes = {k: dict(negativeToPositive=n, scores={}) for k, n in sorted(tally.items())}
        overall = {}
        tables, scores = baseline[name]
        for arm, output in decisions(work, name, ids, inventory, keys, inputs['cohorts'][name]).items():
            old, new = count(rows, output), count(updated, output)
            require(old['tags'] == tables[arm] and summarize(old) == scores[arm], 'Frozen scores differ')
            require(old['unknownPredictions'] == new['unknownPredictions'], 'Changed unknown coverage')
            for key, entry in changes.items():
                entry['scores'][arm] = pair(old['tags'][key], new['tags'][key])
            overall[arm] = pair(scores[arm], summarize(new))
        cohorts[name] = dict(clips=size, labels=61, knownPairs=known, unknownPairs=size * 61 - known,
                             changedClips=changed, changedReferences=sum(tally.values()),
                             changes=changes, overall=overall)
    return dict(inputs=inputs, cohorts=cohorts)


def shifted(old, added, found):
    """A newly positive reference turns an FP into a TP or a TN into a miss."""
    require(type(added) is int and type(found) is int and 0 <= found <= min(added, old['fp'])
            and added - found <= old['negatives'] - old['fp'], 'Impossible reference changes')
    return dict(tp=old['tp'] + found, fp=old['fp'] - found, fn=old['fn'] + added - found)


def verify(summary, archive=ARCHIVE):
    """Verify aggregate arithmetic offline. Reproducing the assignments requires WORK."""
    inputs, baseline = public_inputs(archive)
    require(summary['inputs'] == inputs and summary['cohorts'].keys() == SIZES.keys(), 'Different evidence')
    for name, info in summary['cohorts'].items():
        tables, scores = baseline[name]
        known = scores['before']['positives'] + scores['before']['negatives']
        require(info['labels'] == 61 and info['clips'] == SIZES[name] and info['knownPairs'] == known
                and info['unknownPairs'] == SIZES[name] * 61 - known, 'Changed reference coverage')
        changes = info['changes']
        require(changes and changes.keys() <= tables['before'].keys() and info['overall'].keys() == set(ARMS),
                'Missing or unexpected result')
        counts = [entry['negativeToPositive'] for entry in changes.values()]
        total = info['changedReferences']
        require(all(type(n) is int and n > 0 for n in counts) and total == sum(counts)
                and max(counts) <= info['changedClips'] <= min(SIZES[name], total), 'Wrong change counts')
        recovered = Counter()
        for key, entry in changes.items():
            values = entry['scores']
            require(values.keys() == set(ARMS) and (key in INCUMBENT or values['release'] == values['incumbent']),
                    'Different comparison or optional routing')
            for arm, result in values.items():
                old = tables[arm][key]
                found = result['alternative']['tp'] - old['tp']
                new = shifted(old, entry['negativeToPositive'], found)
                require(result == pair(old, new), 'Incorrect label arithmetic')
                recovered[arm] += found
        for arm, old in scores.items():
            expected = pair(old, shifted(old, total, recovered[arm]))
            require(info['overall'][arm] == expected, 'Incorrect overall arithmetic')
    require(digest(canonical(summary)) == SEAL, 'Different aggregate seal')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--work', type=Path)
    mode.add_argument('--verify', action='store_true')
    args = parser.parse_args()
    result = report(args.work) if args.work else load(args.output)
    verify(result)
    if args.work:
        args.output.write_text(json.dumps(result, indent=2, allow_nan=False) + '\n')
    for dataset, data in result['cohorts'].items():
        print(dataset, data['changedReferences'], 'additional positives on', data['changedClips'], 'recordings')
