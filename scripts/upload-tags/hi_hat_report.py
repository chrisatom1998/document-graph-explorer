"""Reproduce the isolated hi-hat comparison from verified test data.

The disputed additions are evaluated in a separate column, after the app
has resolved every tag and umbrella. They never become training examples.
"""
import argparse
from collections import Counter
import json
from pathlib import Path

import numpy as np

from astra import digest
from astra_selection import POLICY
from catalog_listen import PROMPT, load, prompt_labels, seal, validate_batch
from compare import metrics, ratio
from compare_astra import annotation_identity, count, input_identity, local_labels, read_decisions, verify_local
from hi_hat_panel import SOURCES, TAGS, banks, references
from short_instruments import check_model, features
from train import MODEL, read_rows
from verify_astra import BASE, MODELS, require

MANIFEST = 'b511e1608d26b8d160d348da69b9f63912a61c4f56834998aa8d1d8b748d6354'
TASK = '5188c17b16d921bd6d7545c460912106cfe50f79d80cca7ff3f4ca900442232e'
ANSWERS = '5c851999cb758c2d5381f95a315cdc0a4a78f683bafa3876aefe7495a510f482'
KEYS = {'effect:' + t: t for t in TAGS}
KINDS = ('acoustic', 'electronic')
HAT = 'hi-hat'


def proposed(labels, short_probability, tagger):
    require(0 <= short_probability <= 1 and 0 <= tagger <= 1, 'Invalid score')
    if short_probability >= .867 and tagger < .02:
        return labels | {HAT}
    return set(labels)


def trial(work, items, identity, original):
    pattern = 'hats-test-files.' + identity + '.' + MODELS['clap'][:8] + '-' + MODELS['tagger'][:8] + '.*.jsonl'
    cache = read_rows((work / 'cache').glob(pattern))
    require(cache.keys() == original.keys(), 'Missing kit features')
    model = load(MODEL / 'short-clip.json', POLICY['shortClip'])
    check_model(model)
    [head] = [h for h in model['heads'] if h['group'] == 'production' and h['label'] == HAT]
    require(head['threshold'] == .867, 'Different one-shot classifier')
    index = load(MODEL.parent / 'tagger-model/model.json')['classes'].index('cat:' + HAT)
    for r in items:
        x = cache[r['id']]
        require(x['group'] == r['artist'] and x['clapAudio'] == 'file' and 0 < r['seconds'] <= 2.25
                and abs(x['duration'] - r['seconds']) < .001 and len(x['clap']) == len(x['tagger']) == 1,
                'Incomplete one-shot coverage')
    X = features([cache[i]['clap'][0]['embedding'] for i in original], model)
    scores = 1 / (1 + np.exp(-np.clip(X @ head['weights'] + head['bias'], -35, 35)))
    return {uid: proposed(original[uid], score, cache[uid]['tagger'][0]['scores'][index])
            for uid, score in zip(original, scores)}


def local(work, items, identity, arm, policy):
    folder = work / 'hat-comparisons'
    evidence = load(folder / (arm + '.json'))
    require(evidence['models'] == MODELS and evidence['policyFiles'] == policy
            and evidence['inputIdentity'] == identity and evidence['complete']
            and evidence['clips'] == len(items) and evidence['mode'] == 'full'
            and not evidence['withNames'] and not evidence['reliableOnly'] and evidence['clapAudio'] == ['file']
            and evidence['annotationIdentity'] == annotation_identity(items, KEYS, sparse=True),
            'Wrong source, settings or models')
    decisions = read_decisions((folder / (arm + '-labels.json')).read_bytes())
    values = local_labels(decisions, KEYS)
    verify_local(count(items, {r['id']: r['seconds'] for r in items}, values, KEYS, sparse=True), evidence)
    return values


def summarize(rows, labels, tag):
    values = Counter((row['labels']['cat:' + tag], tag in labels[row['id']])
                     for row in rows if 'cat:' + tag in row['labels'])
    tp, fp, fn = values[1, True], values[0, True], values[1, False]
    m = metrics([dict(tp=tp, fp=fp, fn=fn, positives=tp + fn, negatives=fp + values[0, False])])
    return {k: m[k] for k in ('tp', 'fp', 'fn', 'negatives', 'precision', 'recall', 'f1')}


def screen(cohorts, by_group):
    pairs = [(r['release'], r['trial']) for r in by_group.values()]
    require(all(a['tp'] <= b['tp'] and a['fp'] <= b['fp'] for a, b in pairs), 'Expected additions only')
    new = sum(b['tp'] - a['tp'] for a, b in pairs)
    extra = sum(b['fp'] - a['fp'] for a, b in pairs)
    groups = sum(b['tp'] > a['tp'] for a, b in pairs)
    gain = all(cohorts[k][HAT]['trial']['f1'] >= cohorts[k][HAT]['release']['f1'] for k in KINDS)
    return dict(newMatches=new, newExtras=extra, positiveGroups=groups, incrementalPrecision=ratio(new, new + extra),
                neitherF1Decreased=gain, passesKitTest=new >= 8 and groups >= 2 and new >= 4 * extra and gain)


def verify(summary):
    """Recheck the published screen without reloading recordings or agent answers."""
    require((summary['sources'], summary['manifest'], summary['task'], summary['prompt'], summary['answers']) ==
            (SOURCES, MANIFEST, TASK, PROMPT, ANSWERS), 'Wrong test identity')
    require(summary['clips'] == 528 and summary['cropped'] == 209, 'Wrong hit count')
    source = banks()
    groups = summary['hiHatByCreator']
    data = summary['cohorts']
    require(set(data) == set(KINDS) and set(groups) == {b['group'] for b in source}, 'Missing groups')
    for kind in KINDS:
        kits = [b for b in source if b['kind'] == kind]
        artists = {b['group'] for b in kits}
        require(set(data[kind]) == set(TAGS), 'Missing drum classes')
        for tag, scores in data[kind].items():
            expected = {'before', 'release', 'astra'} | ({'trial'} if tag == HAT else set())
            require(set(scores) == expected, 'Missing comparison')
            actual = Counter(references(drum).get('cat:' + tag)
                             for bank in kits for drum, values in bank['hits'].items() for _ in values)
            for model, row in scores.items():
                tp, fp, fn = (row[k] for k in ('tp', 'fp', 'fn'))
                require(all(type(v) is int and v >= 0 for v in (tp, fp, fn)) and tp + fn == actual[1]
                        and fp <= row['negatives'] == actual[0] and row['precision'] == ratio(tp, tp + fp)
                        and row['recall'] == ratio(tp, tp + fn) and row['f1'] == ratio(2 * tp, 2 * tp + fp + fn),
                        'Invalid count or metric')
                if tag == HAT:
                    require(all(sum(groups[a][model][k] for a in artists) == row[k]
                                for k in ('tp', 'fp', 'fn', 'negatives')), 'Inconsistent creator counts')
    for model in data['acoustic'][HAT]:
        false_alarms = summary['falseAlarmsByInstrument'][model]
        require(HAT not in false_alarms and sum(false_alarms.values()) ==
                sum(data[k][HAT][model]['fp'] for k in KINDS), 'Incorrect hi-hat confusions')
    require(screen(data, groups) == summary['test'], 'Different trial decision')


def report(work):
    items = load(work / 'catalog-hats/test.json', MANIFEST)['items']
    sources = {f'hats:{key}': (bank['group'], bank['kind'], drum)
               for bank in banks() for drum, ids in bank['hits'].items() for key in ids}
    require(len(sources) == len(items) and all(sources[r['id']] == (r['artist'], r['kind'], r['drum'])
            and r['labels'] == references(r['drum']) for r in items), 'Different instruments or artists')
    base = (work / 'catalog-hats').resolve()
    require(all(digest((base / 'audio' / (r['id'][5:] + '.flac')).read_bytes()) == r['sha256']
                for r in items), 'Changed processed recordings')
    identity = input_identity(base, items, '.flac')
    forecasts = {a: local(work, items, identity, a, m) for a, m in [('before', BASE), ('release', POLICY)]}
    forecasts['trial'] = trial(work, items, identity, forecasts['release'])
    session = work / 'catalog-listening/hats-test'
    require(seal(work, 'hats-test', TASK)['answersSha256'] == ANSWERS, 'Different listening task')
    values = load(session / 'answers.json', ANSWERS)
    validate_batch(values, list(sources), prompt_labels((work / 'catalog-prompt.txt').read_bytes()))
    forecasts['astra'] = values

    def scores(rows, tag):
        return {key: summarize(rows, predictions, tag) for key, predictions in forecasts.items()
                if tag == HAT or key != 'trial'}

    cohorts = {k: {t: scores([r for r in items if r['kind'] == k], t) for t in TAGS} for k in KINDS}
    groups = {a: scores([r for r in items if r['artist'] == a], HAT) for a in sorted({r['artist'] for r in items})}
    errors = {a: Counter(r['drum'] for r in items if r['drum'] != HAT and HAT in preds[r['id']])
              for a, preds in forecasts.items()}
    return dict(sources=SOURCES, manifest=MANIFEST, prompt=PROMPT, task=TASK, answers=ANSWERS,
                clips=len(items), cropped=sum(r['cropped'] for r in items), cohorts=cohorts, hiHatByCreator=groups,
                falseAlarmsByInstrument=errors, test=screen(cohorts, groups))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument('--work', type=Path)
    modes.add_argument('--verify', action='store_true')
    args = parser.parse_args()
    result = load(args.output) if args.verify else report(args.work)
    verify(result)
    if args.work:
        args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False) + '\n')
    print(result['test'])
