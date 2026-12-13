"""Explore two assumptions after the blind comparison. Never use this to select a model.

Run sensitivity.py WORK REPORTS after collecting the sealed agent predictions
and producing combinations.json and combinations-transfer.json. Uses no audio.
"""
import argparse
import csv
import json
from pathlib import Path

from astra import (LABELS, MIXED, MODEL, TRANSFER, check_lock, digest, require_public,
                   unique_fields, verify_agent_answers)
from astra_selection import load_selection
from compare import bootstrap, metrics
from compare_astra import (annotation_identity, by_sound, count, keep_short_local, local_labels,
                           read_decisions, truth)
from report import load
from transfer import PREVIOUS, ROOT, uploader
from verify_astra import ANNOTATIONS, RUNS, TRANSFER_ANNOTATIONS, check_metrics, require

PRIOR_SHA256 = '76e3be85d003f003fc08e89f8a8ecc8182471b031781d2eaa355d666a1397a5d'


def prior_recordings():
    prior = {}
    for folder in PREVIOUS:
        with (ROOT / 'docs/evaluations' / folder / 'manifest.csv').open(newline='') as f:
            for row in csv.DictReader(f):
                name = uploader(row['uploader'])
                require(name and prior.setdefault(row['id'], name) == name, 'Conflicting prior uploader')
    require(digest(json.dumps(prior, sort_keys=True).encode()) == PRIOR_SHA256, 'Prior manifests changed')
    return prior


def subsets(items, prior):
    """An unseen ID can still be from an uploader in a previous experiment."""
    names = set(prior.values())
    unseen_clip, unseen_uploader = [], []
    for row in items:
        name = uploader(row['artist'].removeprefix('freesound-user:'))
        require(name and prior.get(row['id'], name) == name, 'Missing or inconsistent uploader')
        if row['id'] not in prior:
            unseen_clip.append(row)
        if name not in names:
            unseen_uploader.append(row)
    return unseen_clip, unseen_uploader


def guitar_parent(tags):
    """Hypothetical parent propagation on predictions only. Preserve the original judgments."""
    return set(tags) | ({'guitar'} if 'bass guitar' in tags else set())


def summarize(items, seconds, keys, predictions, *, propagate=False):
    reports = {}
    for run, tags in predictions.items():
        subset = {r['id']: tags[r['id']] for r in items}
        if propagate:
            subset = {uid: guitar_parent(labels) for uid, labels in subset.items()}
        reports[run] = count(items, seconds, subset, keys)
    return dict(clips=len(items), uploaders=len(reports['release']['groupCounts']),
                scores={name: metrics([r['all'] for r in report['current'].values()])
                        for name, report in reports.items()},
                astraVsRelease=bootstrap(reports['release'], reports[MODEL]))


def read(path):
    return json.loads(path.read_text(), object_pairs_hook=unique_fields)


def evaluate(work, reports, dataset, prior):
    task, annotations = {'eval': (MIXED, ANNOTATIONS), 'transfer': (TRANSFER, TRANSFER_ANNOTATIONS)}[dataset]
    combos = read(reports / ('combinations.json' if task is MIXED else 'combinations-transfer.json'))
    items = read(work / dataset / (dataset + '.json'))['items']
    lock = check_lock(work, task)
    require_public(lock, task)
    seconds = {v['uid']: v['seconds'] for v in lock['clips'].values()}
    answers = read(work / task.folder / 'agents-predictions.json')
    signature = verify_agent_answers(task.folder, answers)
    require(signature == combos['runs'][MODEL]['answersSha256'], 'Different blind judgments')
    keys = {k: k.split(':', 1)[1] for k in load(work, dataset, 'release', 'full')['current']}
    require(len(keys) == len(LABELS) and set(keys.values()) == set(LABELS)
            and annotation_identity(items, keys) == annotations == combos['annotations'], 'Wrong references')
    predictions = {}
    for run in (*RUNS, 'release'):
        raw = (work / dataset / (run + '-labels.json')).read_bytes()
        require(digest(raw) == combos['runs'][run]['decisionsSha256'], 'Different local decisions')
        predictions[run] = local_labels(read_decisions(raw), keys)
    selected = load_selection(reports / 'selection.json')
    require(selected == combos['selected'], 'Different development choices')
    predictions[MODEL] = answers
    predictions['bySound'] = by_sound(predictions['release'], answers, selected)
    predictions['keepUnder10Local'] = keep_short_local(predictions['release'], answers, seconds)
    raw = summarize(items, seconds, keys, predictions)
    for run, score in raw['scores'].items():
        check_metrics(combos['runs'][run]['parts']['all']['labels'], score)

    bass = [truth(row) for row in items if row['labels']['cat:bass guitar'] in ('present', 1)]
    clips, artists = subsets(items, prior)
    result = dict(annotations=annotations, answersSha256=signature, original=raw,
                  bassGuitarReferences=len(bass), alsoGuitar=sum('guitar' in t for t in bass),
                  withGuitarParent=summarize(items, seconds, keys, predictions, propagate=True),
                  priorClips=len(items) - len(clips), clipsFromPriorUploaders=len(items) - len(artists))
    if task is TRANSFER:
        require(len(artists) == len(items), 'Prior recording or uploader in transfer')
    else:
        result.update(withoutPriorClips=summarize(clips, seconds, keys, predictions),
                      withoutPriorUploaders=summarize(artists, seconds, keys, predictions))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('reports', type=Path)
    args = parser.parse_args()
    prior = prior_recordings()
    output = dict(note='Exploratory only. Each check varies one assumption. All predictions of bass guitar '
                       'also imply guitar in withGuitarParent. References stay fixed. The historical checks '
                       'exclude only the listed experiments. Neither check changes the model selection.',
                  priorManifests=PREVIOUS, priorSha256=PRIOR_SHA256,
                  cohorts={d: evaluate(args.work, args.reports, d, prior) for d in ('eval', 'transfer')})
    (args.reports / 'sensitivity.json').write_text(json.dumps(output, indent=2, allow_nan=False) + '\n')
