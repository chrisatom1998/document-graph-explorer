"""Compare fixed policies for one-shot hi-hats using verified cached model outputs.

python scripts/upload-tags/cymbal_trial.py WORK
Only the aggregate output may be published. Do not copy audio or per-clip scores.
"""
import argparse
from collections import Counter
import json
from pathlib import Path

import numpy as np

from astra import digest
from astra_selection import POLICY
from catalog_listen import canonical, load, seal
from compare_astra import annotation_identity, input_identity, read_decisions
from cymbal_panel import PANELS
from hi_hat_report import HAT, MANIFEST, MODEL, read_rows
from verify_astra import BASE, MODELS, SCOPE, require

OUTPUTS = ['cat:hi-hat', 'cat:crash cymbal', 'cat:cymbal']
KEY = 'effect:' + HAT
VETO = dict(POLICY, policy='651c63c408f218078a6a0df8d34bfc8219090a359a72c02252bd4d2485cb99fa')
TASK = '962090201197794c8f54153ce1e28ab2cbbbead63ef57dc496bb1b3aa4892416'
ANSWERS = '58424779be922847bf33078b04cf17d4ea92e69b79f523b2e9c3f9e150342843'


def logits(scores):
    x = np.clip(scores, .0001, .9999)
    return np.log(x / (1 - x))


def weights(groups, targets):
    cell = Counter(zip(groups, targets))
    result = np.array([1 / np.sqrt(cell[key]) for key in zip(groups, targets)])
    for value in (0, 1):
        mask = targets == value
        require(mask.any(), 'Missing training class')
        result[mask] *= .5 * len(result) / result[mask].sum()
    return result


def fit(rows):
    from sklearn.linear_model import LogisticRegression

    x = logits([r['scores'] for r in rows])
    y = np.array([r['target'] for r in rows])
    model = LogisticRegression(C=1, solver='lbfgs', max_iter=2000, tol=1e-10)
    model.fit(x, y, sample_weight=weights([r['group'] for r in rows], y))
    require(model.n_iter_[0] < model.max_iter, 'Fit did not converge')
    return dict(weights=model.coef_[0].round(8).tolist(), bias=round(float(model.intercept_[0]), 8))


def veto(scores, rule, model):
    if rule is None or len(scores) != 3 or not all(0 <= v <= 1 for v in scores):
        return False
    hat, crash, cymbal = scores
    if crash < .15 or cymbal < .09:
        return False
    if rule == 'simple':
        return crash >= .5 and crash > hat
    require(rule in [n / 20 for n in range(1, 11)], 'Bad threshold')
    return bool(logits(scores) @ model['weights'] + model['bias'] < np.log(rule / (1 - rule)))


def panel(work, name):
    if name in PANELS:
        folder = work / 'hat-fitting'
        manifest = load(folder / f'metal-{name}.json', PANELS[name])['items']
        return folder, name + '-', 'metal-' + name, manifest, input_identity(folder, manifest, '.flac')
    if name == 'hats-test':
        manifest = load(work / 'catalog-hats/test.json', MANIFEST)['items']
        return work / 'hat-comparisons', '', name, manifest, input_identity(work / 'catalog-hats', manifest, '.flac')
    return work / name, '', name, None, None


def matched(evidence, expected):
    require(evidence['models'] == MODELS and evidence['policyFiles'] == expected and evidence['complete']
            and evidence['mode'] == 'full' and not evidence['withNames'] and not evidence['reliableOnly']
            and evidence['scope'] == SCOPE and evidence['clapBackend'] == 'cpu'
            and evidence['clapAudio'] == ['file'], 'Unmatched comparator')


def dataset(work, name):
    folder, prefix, base, items, fingerprint = panel(work, name)
    data = {}
    annotations = None
    for arm, expected in [('release', POLICY), ('before', BASE)]:
        if arm == 'before' and name not in ('test', 'hats-test'):
            continue
        evidence = load(folder / (prefix + arm + '.json'))
        matched(evidence, expected)
        if annotations is None:
            annotations = evidence['annotationIdentity']
        require(annotations == evidence['annotationIdentity'], 'Different references')
        if fingerprint is None:
            fingerprint = evidence['inputIdentity']
        require(fingerprint == evidence['inputIdentity'], 'Different replay input')
        if name in PANELS:
            require(annotation_identity(items, {KEY: HAT}, sparse=True) == evidence['annotationIdentity'],
                    'Different instruments')
        data[arm] = read_decisions((folder / (prefix + arm + '-labels.json')).read_bytes())
    pattern = f"{base}-files.{fingerprint}.{MODELS['clap'][:8]}-{MODELS['tagger'][:8]}.*.jsonl"
    features = read_rows((work / 'cache').glob(pattern))
    require(len(features) == evidence['clips'] and all(set(features) == set(rows) for rows in data.values()),
            'Incomplete coverage')
    classes = load(MODEL.parent / 'tagger-model/model.json')['classes']
    indices = [classes.index(label) for label in OUTPUTS]
    if items is not None:
        require(len(items) == len(features) and all(
            features[r['id']]['labels'][KEY] == r['labels']['cat:hi-hat']
            and features[r['id']]['group'] == r['artist']
            and 0 < r['seconds'] <= 2.25 and abs(features[r['id']]['duration'] - r['seconds']) < .001
            for r in items), 'Unmatched recording')
    if name == 'test':
        require(seal(work, 'metal-test', TASK) == dict(clips=156, answersSha256=ANSWERS), 'Changed blind answers')
        answers = load(work / 'catalog-listening/metal-test/answers.json')
        require(answers.keys() == features.keys(), 'Different listening inputs')
    result = []
    for uid, row in sorted(features.items()):
        if not (0 < row['duration'] <= 2.25):
            continue
        pred = {k: KEY in v[uid] for k, v in data.items()}
        require(row['clapAudio'] == 'file' and len(row['tagger']) == 1, 'Incomplete one-shot coverage')
        scores = [row['tagger'][0]['scores'][i] for i in indices]
        require(all(0 <= s <= 1 for s in scores), 'Invalid scores')
        if name == 'test':
            pred['astra'] = HAT in answers[uid]
        result.append(dict(uid=uid, group=row['group'], target=row['labels'].get(KEY), scores=scores, **pred))
    require(items is None or len(result) == len(items), 'Wrong duration')
    return result


def select(controls, validation, model):
    table = []
    for rule in ['simple'] + [n / 20 for n in range(1, 11)]:
        removed = [r for r in validation if r['release'] and veto(r['scores'], rule, model)]
        lost = sum(r.get('target') != 0 for r in removed)
        other = sum(r['release'] and r['target'] != 0 and veto(r['scores'], rule, model) for r in controls)
        groups = {r['group'] for r in removed if r['target'] == 0}
        acoustic = bool(groups & {'enoe', 'DanVGC++', 'VCSL'})
        table.append(dict(rule=rule, lost=lost, otherLost=other, extrasRemoved=len(removed) - lost,
                          groups=len(groups), acoustic=acoustic,
                          eligible=not (lost or other) and len(groups) >= 2 and acoustic))
    eligible = [r for r in table if r['eligible']]
    rule = max(eligible, key=lambda r: r['extrasRemoved'])['rule'] if eligible else None
    return rule, table


def summarize(rows, arm, rule=None, model=None):
    c = Counter()
    for r in rows:
        y = r['target']
        require(y in (0, 1), 'Missing test reference')
        found = r[arm] and not veto(r['scores'], rule, model)
        c[y, found] += 1
    a, b, d = c[1, True], c[0, True], c[1, False]
    return dict(tp=a, fp=b, fn=d, tn=c[0, False], precision=a / (a + b) if a + b else None,
                recall=a / (a + d) if a + d else None, f1=2 * a / (2 * a + b + d) if a + b + d else None)


def verify_runtime(work, name, rows, rule, model):
    folder, prefix, *_ = panel(work, name)
    original = load(folder / (prefix + 'release.json'))
    replay = load(folder / (prefix + 'veto.json'))
    matched(replay, VETO)
    require(all(replay[k] == original[k] for k in ('inputIdentity', 'annotationIdentity', 'clips')),
            'Different app replay')
    before, actual = [read_decisions((folder / (prefix + a + '-labels.json')).read_bytes())
                      for a in ('release', 'veto')]
    require(before.keys() == actual.keys() == {r['uid'] for r in rows}, 'Missing decisions')
    changed = 0
    for row in rows:
        uid = row['uid']
        expected = set(before[uid])
        if veto(row['scores'], rule, model):
            expected.discard(KEY)
        require(len(actual[uid]) == len(expected) and set(actual[uid]) == expected,
                'Unexpected change in app decisions')
        changed += expected != set(before[uid])
    return dict(clips=len(rows), removed=changed, decisions=digest(canonical(actual)))


def report(work, runtime=False):
    train, validation = dataset(work, 'fit'), dataset(work, 'valid')
    model = fit(train)
    controls = [row for name in ('tune', 'valid-drums', 'valid-hit') for row in dataset(work, name)]
    rule, table = select(controls, validation, model)
    result = dict(manifests=PANELS, task=TASK, answers=ANSWERS, fit=model, validation=table, selected=rule)
    result['validationRelease'] = summarize(validation, 'release')

    def compare(rows, arms):
        values = {arm: summarize(rows, arm) for arm in arms}
        if rule is not None:
            values['trial'] = summarize(rows, 'release', rule, model)
        return values

    test = dataset(work, 'test')
    arms = ['before', 'release', 'astra']
    result['test'] = compare(test, arms)
    result['kits'] = {group: compare([r for r in test if r['group'] == group], arms)
                      for group in sorted({r['group'] for r in test})}
    if rule is None:
        return result
    prior = dataset(work, 'hats-test')
    cohorts = load(work / 'catalog-hats/test.json', MANIFEST)['items']
    groups = {r['artist'] for r in cohorts if r['kind'] == 'acoustic'}
    result['previous'] = {kind: compare([r for r in prior if (r['group'] in groups) == (kind == 'acoustic')],
                                         ['before', 'release']) for kind in ['acoustic', 'electronic']}
    result['lost'] = {k: sum(r['release'] and r['target'] != 0 and veto(r['scores'], rule, model)
                             for r in dataset(work, k)) for k in ('eval', 'transfer', 'drum-hit')}
    new, old = result['test']['trial'], result['test']['release']
    acoustic, electronic = result['previous']['acoustic'], result['previous']['electronic']
    result['checks'] = {
        'fewerExtras': old['fp'] > 0 and new['fp'] <= .75 * old['fp'],
        'recall': new['recall'] + .05 >= old['recall'],
        'higherF1': new['f1'] > old['f1'],
        'kits': all(r['trial']['f1'] >= r['release']['f1'] for r in result['kits'].values()),
        'previousAcoustic': acoustic['trial']['f1'] >= acoustic['before']['f1'],
        'previousElectronic': electronic['trial']['f1'] >= electronic['release']['f1'],
        'noOtherLoss': not any(result['lost'].values()),
    }
    if runtime:
        require(rule == 'simple' and all(result['checks'].values()), 'Ineligible rule')
        result['runtime'] = dict(policy=VETO, test=verify_runtime(work, 'test', test, rule, model),
                                 prior=verify_runtime(work, 'hats-test', prior, rule, model))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--runtime', action='store_true', help='Verify app output against the independent rule')
    args = parser.parse_args()
    print(json.dumps(report(args.work.resolve(), args.runtime), indent=2, allow_nan=False))
