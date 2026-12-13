"""Compare the frozen one-shot water fallback on individual releases and sparse FSD50K labels."""
import argparse
import json
from pathlib import Path

from astra import digest
from astra_selection import POLICY
from catalog_listen import REFERENCES, canonical, load, seal
from catalog_references import fsd_classes
from catalog_score import (INCUMBENT, LABELS, combine, count, inventory_keys, picker_aliases,
                           prior, read_answers, source_rows, summarize)
from compare_astra import annotation_identity, input_identity, read_decisions
from fsd_sensitivity import augment, score
from verify_astra import BASE, MODELS, SCOPE, require
from water_direct import DIRECT_PROMPT, TASKS, direct
from water_panel import PANEL

TASK = TASKS['water-test']
ANSWERS = '0f1c9f1d089deaab1be35ffa8a4312f67df9532a057c2e2c2f53e8096c56181e'
TRIAL = dict(POLICY, policy='ee2ba1ed7dcd7ed73e6774763743d1f9a7f425b8de33c5b3a25d1ea174fc54e8')
WATER = 'effect:water ambience'
PARENT = 'effect:ambience'
NAMES = ('eval', 'transfer', 'short-test')


DIRECT_ANSWERS = {
    'water-test': 'e2259c1aebed9b6af59a907484b939482831578c5ecf056f33f95319bc1aeedb',
    'short-test': '3d9413127c7faed367f4c5546076d216a33fcc62b091bd7bd27c5ceba29c9883',
}


def direct_water(work, cohort, ids):
    answers = direct(work, cohort)
    require(answers.keys() == ids and digest(canonical(answers)) == DIRECT_ANSWERS[cohort],
            'Different direct listening answers')
    return {uid: {WATER} if 'water ambience' in labels else set() for uid, labels in answers.items()}


def picked(release, direct_tags, seconds):
    """Apply only the direct tags actually enabled for this duration."""
    selected = INCUMBENT | {WATER} if 0 < seconds <= 2.25 else INCUMBENT
    return combine(release, direct_tags, selected)


def instruments(work, data, keys):
    groups = {key: {r['id'] for r in data if r['dataset'] == key} for key in ('drum-hit', 'test-hit')}
    require([len(group) for group in groups.values()] == [250, 502], 'Changed control sets')
    old = prior(work, 'hits', keys, set.union(*groups.values()))
    return {k: dict(clips=len(group), water=sum(WATER in old[uid] for uid in group)) for k, group in groups.items()}


def direct_checks(control, cohorts, negative):
    def enough(tp, fp, fn, **_):
        return dict(precision=tp > 0 and tp >= .6 * (tp + fp),
                    recall=tp > 0 and tp >= .3 * (tp + fn))

    fresh = control['total']
    short = [cohorts[name]['expanded']['shortWater'] for name in NAMES]
    other = {k: sum(t['directWater'][k] for t in short) for k in ('tp', 'fp', 'fn')}
    primary = cohorts['eval']['frozen']
    tables = [cohorts[name]['frozen']['overall'] for name in ('eval', 'transfer')]
    return dict(freshHigher=fresh['direct']['f1'] > fresh['release']['f1'],
                freshMatches=fresh['direct']['tp'] >= 5,
                freshRates=all(enough(**fresh['direct']).values()),
                validationHigher=short[-1]['directWater']['f1'] > short[-1]['release']['f1'],
                otherRates=all(enough(**other).values()),
                controls=negative['drum-hit']['water'] <= .01 * negative['drum-hit']['clips'],
                primaryExtras=all(primary[k][a]['fp'] <= .75 * primary[k]['before']['fp']
                                  for k in ('overall', 'original44') for a in ('release', 'directWater')),
                noMaterialLoss=all(t['directWater']['f1'] >= t['incumbent']['f1'] - .005 for t in tables))


def paired(folder, rows, inventory, fresh=False):
    aliases, allowed = picker_aliases(inventory), {t['key'] for t in inventory['labels']}
    output = {}
    shared = None
    for arm, policy in [('before', BASE), ('release', POLICY), ('trial', TRIAL)]:
        name = 'splash' if arm == 'trial' and not fresh else arm
        evidence = load(folder / (name + '.json'))
        require(evidence['policyFiles'] == policy and evidence['models'] == MODELS and evidence['complete']
                and evidence['scope'] == SCOPE and evidence['mode'] == 'full' and not evidence['reliableOnly']
                and evidence['clapBackend'] == 'cpu' and evidence['clapAudio'] == ['file']
                and not evidence['withNames'] and evidence['clips'] == len(rows), 'Incomplete replay')
        identity = (evidence['inputIdentity'], evidence['annotationIdentity'])
        if shared is None:
            shared = identity
        require(identity == shared, 'Different replays')
        raw = read_decisions((folder / (name + '-labels.json')).read_bytes())
        require(raw.keys() == {r['id'] for r in rows}, 'Wrong decision set')
        output[arm] = {uid: {aliases.get(v, v) for v in labels} & allowed for uid, labels in raw.items()}
    for row in rows:
        uid = row['id']
        old, new = output['release'][uid], output['trial'][uid]
        require(old <= new and new - old <= {WATER, PARENT}, 'Unexpected effect on other tags')
        if new != old:
            require(0 < row['seconds'] <= 2.25 and WATER in new - old and PARENT in new,
                    'Unexpected added tags')
    return output, shared


def totals(rows, predictions, keys=None):
    local = [dict(r, labels={k: v for k, v in r['labels'].items() if keys is None or k in keys}) for r in rows]
    return {arm: score(summarize(count(local, {r['id']: pred[r['id']] for r in rows})))
            for arm, pred in predictions.items()}


def water_control(work, inventory):
    folder = work / 'catalog-water'
    rows = load(folder / 'test.json', PANEL)['items']
    require(len(rows) == len({r['artist'] for r in rows}) == 51, 'Repeated or missing creators')
    output, shared = paired(work / 'water-comparisons', rows, inventory, fresh=True)
    require(shared == (input_identity(folder, rows, '.flac'),
                       annotation_identity(rows, {WATER: 'water ambience'}, sparse=True)), 'Different source audio')
    require(seal(work, 'water-test', TASK) == dict(clips=51, answersSha256=ANSWERS), 'Changed blind answers')
    answers = load(work / 'catalog-listening/water-test/answers.json')
    require(answers.keys() == output['trial'].keys(), 'Incomplete listening answers')
    output['catalog'] = {k: {WATER} if 'water ambience' in v else set() for k, v in answers.items()}
    output['direct'] = direct_water(work, 'water-test', output['release'].keys())
    rows = [dict(r, labels={WATER: r['labels']['cat:water ambience']}) for r in rows]
    groups = {k: totals([r for r in rows if r['group'] == k], output)
              for k in sorted({r['group'] for r in rows})}
    return dict(total=totals(rows, output), byGroup=groups)


def context(work, inventory, keys, data, name):
    other = name == 'short-test'
    folder = work / 'catalog-replay' / name if other else work / name
    rows = source_rows(work, name, data, keys)
    decisions, _ = paired(folder, rows, inventory)
    part = 'dev' if other or name == 'tune' else 'eval'
    enriched, changes, clips = augment(rows, fsd_classes(work, part), inventory, part=part)
    results = dict(clips=len(rows), changed=clips, additional=changes)
    if not other:
        a = load(folder / 'release-reliable-only.json')
        b = load(folder / 'splash-reliable-only.json')
        require(a['reliableOnly'] and b['reliableOnly'] and a['policyFiles'] == POLICY and b['policyFiles'] == TRIAL
                and all(a[k] == b[k] for k in ['inputIdentity', 'models', 'current', 'groupCounts']),
                'Reliable-only changed')
    if name != 'tune':
        decisions['catalog'] = read_answers(work, name, keys)
        if other:
            water = direct_water(work, name, decisions['release'].keys())
            decisions['directWater'] = {k: combine(v, water[k], {WATER}) for k, v in decisions['release'].items()}
        else:
            narrow = prior(work, name, keys, set(decisions['release']))
            decisions['incumbent'] = {k: combine(v, narrow[k], INCUMBENT) for k, v in decisions['release'].items()}
            decisions['directWater'] = {r['id']: picked(decisions['release'][r['id']], narrow[r['id']], r['seconds'])
                                        for r in rows}
            decisions['routed'] = {k: combine(v, narrow[k], INCUMBENT) for k, v in decisions['trial'].items()}
    narrow = {keys[k] for k in LABELS}
    def short(records):
        return [r for r in records if r['seconds'] <= 2.25]
    for key, source in [('frozen', rows), ('expanded', enriched)]:
        subset = short(source)
        results[key] = dict(overall=totals(source, decisions), short=totals(subset, decisions),
                            shortWater=totals(subset, decisions, {WATER}))
        if key == 'frozen':
            results[key].update(original44=totals(source, decisions, narrow),
                                short44=totals(subset, decisions, narrow))
    return results


def check(control, cohorts):
    new = control['total']['trial']
    old = control['total']['release']
    matches = new['tp'] - old['tp']
    primary = cohorts['eval']['frozen']
    def delta(name, truth, key):
        table = cohorts[name][truth][key]
        return (table['trial']['f1'] or 0.) - (table['release']['f1'] or 0.)
    return dict(newMatches=matches >= 5,
                freshPrecision=new['tp'] >= .6 * (new['tp'] + new['fp']),
                freshRecall=new['tp'] >= .3 * (new['tp'] + new['fn']),
                primaryExtras=all(primary[key]['trial']['fp'] <= .75 * primary[key]['before']['fp']
                                  for key in ('overall', 'original44')),
                noMaterialLoss=all(delta(name, 'frozen', 'overall') >= -.005 for name in ('eval', 'transfer')),
                improvedWater=sum((cohorts[name]['expanded']['shortWater']['trial']['tp']
                                   - cohorts[name]['expanded']['shortWater']['release']['tp']) for name in NAMES) > 0
                and all(delta(name, 'expanded', 'shortWater') >= 0 for name in NAMES))


def report(work):
    inventory, keys = inventory_keys(work)
    data = load(work / 'catalog-references/items.json', REFERENCES)
    control = water_control(work, inventory)
    cohorts = {name: context(work, inventory, keys, data, name) for name in ('tune', *NAMES)}
    negative = instruments(work, data, keys)
    second = dict(prompt=DIRECT_PROMPT, tasks=TASKS, answers=DIRECT_ANSWERS,
                  negative=negative, checks=direct_checks(control, cohorts, negative))
    return dict(directStudy=second, panel=PANEL, task=TASK, answers=ANSWERS, trial=TRIAL['policy'], control=control,
                cohorts=cohorts, checks=check(control, cohorts))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    args = parser.parse_args()
    print(json.dumps(report(args.work.resolve()), indent=2, allow_nan=False))
