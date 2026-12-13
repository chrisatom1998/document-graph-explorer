"""Verify the original Astra release decision using only aggregate reports.

This is a consistency check on published evidence. It requires neither private
predictions nor audio. The blind scorer verifies those inputs before export.
"""
import argparse
import csv
import json
import math
import re
from fractions import Fraction
from pathlib import Path

from astra import AGENT_SHA256, BATCH_SIZE, LABELS, MIXED, MODEL, TRANSFER, digest, unique_fields
from compare import COUNTS, metrics

RUNS = ('before', 'phase4', 'phase5')
CLIPS = 1402
GROUPS = 744
SCOPE = 'CLAP + tagger replay. Excludes AST, Jamendo, fusion, full-mix heads, event windows and fast drop selection.'
# Derived before scoring from the pinned references. Support is SHA-256 of
# json.dumps({display_key: number_of_positives, ...}, sort_keys=True).
ANNOTATIONS = 'c87f41c8a58c434ab01fae531481d0ecee3af7e9b8f047e007ae8730c6b3e26d'
SUPPORT = '51ec31f2f1204608b9d183a9ee5118c11ae2b7de398a6e8cc47c18da8043264b'
TRANSFER_ANNOTATIONS = '4bfc5314a9b8c86ece71afe927a933c01a0d08d5db2777abe8ba54454712ee5e'
TRANSFER_SUPPORT = '040834253e45457a72536eaa3f814273c03896f941137609fbdade8b8fe550d6'
MODELS = {
    'clap': '021dd4fb962b4ed20cc3a6730b09e0ccf9f9c49931047032118a3b64828513a6',
    'tagger': 'fc39eb42266c520514acbe4745e6aebe1d2b0dac1ab56f007e0d6e5b1411028a',
}
BASE = {
    'learned': 'd5ced61748e4571be9b10a12ce747e03aa2c5d146567b096c3128a9ccee70b11',
    'shortClip': '403ecf67e2daedbc461c05ffc9e41c5e343b931c1db3f4fbac0f9415ec5aa351',
    'policy': 'a9283b2a58cee3e539a67ba1f8b3fc738eeb94930efbba8bdb8ff72a21ec2ad1',
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def table(path, dataset, clips, *, paired=False, tagged=False, part='all'):
    result = {}
    with path.open(newline='') as f:
        for row in csv.DictReader(f):
            if row['part'] != part:
                continue
            if not paired and (row['dataset'], row['mode']) != (dataset, 'full'):
                continue
            key = row['local' if paired else 'run']
            if tagged:
                key = key, row['tag']
            require(key not in result, f'Duplicate primary row in {path.name}')
            if not paired:
                require(int(row['clips']) == clips, f'Wrong sample size in {path.name}')
            result[key] = row
    return result


def counts(row, clips, prefix=''):
    data = {k: int(row[prefix + k if k in ('tp', 'fp', 'fn') else k]) for k in COUNTS}
    require(min(data.values()) >= 0 and data['tp'] + data['fn'] == data['positives']
            and data['fp'] <= data['negatives'] and data['positives'] + data['negatives'] == clips,
            'Impossible tag counts or incomplete support')
    return data


def check_metrics(row, expected, *, rounded=False):
    for key, value in expected.items():
        # The local CSV stores seven decimal places. The JSON stores the full score.
        actual = row[key]
        if rounded:
            value = round(value, 7) if isinstance(value, float) else value
            actual = float(actual) if actual else None
        if isinstance(value, float):
            require(math.isclose(actual, value, abs_tol=1e-12, rel_tol=0), f'Incorrect {key}')
        elif isinstance(value, bool):
            require(actual is value, f'Incorrect {key}')
        else:
            require(actual == value, f'Incorrect {key}')


def exact_f1(row):
    return Fraction(2 * row['tp'], 2 * row['tp'] + row['fp'] + row['fn'])


def verify_release(folder, *, checkout=None, extra_run=None):
    return verify_cohort(folder, 'eval', checkout=checkout, extra_run=extra_run)


def verify_cohort(folder, dataset, *, checkout=None, extra_run=None):
    require(dataset in ('eval', 'transfer'), 'Unknown cohort')
    if dataset == 'eval':
        task, clips, groups, sessions, annotations, support_hash = MIXED, CLIPS, GROUPS, 29, ANNOTATIONS, SUPPORT
    else:
        task, clips, groups, sessions = TRANSFER, 1193, 660, 26
        annotations, support_hash = TRANSFER_ANNOTATIONS, TRANSFER_SUPPORT
    runs = RUNS + ((extra_run,) if extra_run else ())
    require(len(set(runs)) == len(runs) and MODEL not in runs, 'Expected distinct run names')
    summary, protocol = [json.loads((folder / filename).read_text(), object_pairs_hook=unique_fields)
                         for filename in (task.folder + '.json', 'protocol.json')]
    identity = dict(model=MODEL, source='agents', dataset=dataset, promptSha256=digest(task.prompt.encode()),
                    lockSha256=task.sha256, sessionAnswersSha256=AGENT_SHA256[task.folder],
                    answersSha256=AGENT_SHA256[task.folder], clips=clips, sessionClips=clips,
                    paddedForDelivery=0, sessions=sessions, batchSize=BATCH_SIZE)
    for key, expected in identity.items():
        require(summary[key] == expected, 'Wrong primary listening test ' + key)
    pairs = [p for p in protocol['comparisons'] if (p['dataset'], p['mode']) == (dataset, 'full')]
    require(len(pairs) == 1, 'Expected one full evaluation in protocol')
    pair = pairs[0]
    require(pair['clips'] == clips and pair['groups'] == groups and pair['annotations'] == annotations
            and re.fullmatch('[0-9a-f]{64}', pair['input']), 'Unexpected primary inputs or annotations')
    versions, comparisons = protocol['versions'], summary['comparisons']
    local = table(folder / 'scores.csv', dataset, clips)
    require(set(versions) == set(comparisons) == set(local) == set(runs), 'Incomplete or extra local runs')
    require(versions['before']['policyFiles'] == BASE, 'Unexpected original policy')
    if checkout:
        paths = dict(learned='public/sound-model/learned.json', shortClip='public/sound-model/short-clip.json',
                     policy='src/audio/taggerPolicy.json')
        wanted = versions[runs[-1]]['policyFiles']
        actual = {k: digest((checkout / p).read_bytes()) for k, p in paths.items()}
        if wanted != actual and extra_run == 'release' and (folder / 'short-clips/replay.json').is_file():
            # The later one-shot check has its own pinned policy. Accept it only
            # with an identical full decision hash on both evaluation cohorts.
            from release_replay import verify
            replay = verify(folder, checkout)
            require(replay['before'] == wanted and replay['after'] == actual,
                    'Release files differ from checkout')
        else:
            require(wanted == actual, 'Release files differ from checkout')

    tags = table(folder / 'tags.csv', dataset, clips, tagged=True)
    paired = table(folder / (task.folder + '-tags.csv'), dataset, clips, paired=True, tagged=True)
    names = [key for run, key in tags if run == 'before']
    expected = {(run, key) for run in runs for key in names}
    require(set(paired) == set(tags) == expected and len(names) == len(LABELS)
            and {k.split(':', 1)[-1] for k in names} == set(LABELS), 'Incomplete or extra primary tags')
    support = {key: int(tags['before', key]['positives']) for key in names}
    require(digest(json.dumps(support, sort_keys=True).encode()) == support_hash, 'Different reference support')

    scores, challenger = {}, {}
    for run in runs:
        result, version = comparisons[run], versions[run]
        policy = version['policyFiles']
        require(result['input'] == pair['input'] and result['annotations'] == annotations
                and result['localModels'] == version['models'] == MODELS
                and result['localScope'] == version['scope'] == SCOPE
                and version['clapBackend'] == 'cpu' and result['localPolicy'] == policy
                and set(policy) == set(BASE) and all(re.fullmatch('[0-9a-f]{64}', h) for h in policy.values()),
                'Unmatched replay or policy in ' + run)
        rows = []
        for key in names:
            original = counts(tags[run, key], clips)
            require(original['positives'] == support[key] and original == counts(paired[run, key], clips, 'before_'),
                    'Local tag counts differ for ' + key)
            rows.append(original)
            heard = counts(paired[run, key], clips, 'after_')
            require(challenger.setdefault(key, heard) == heard, 'Different Astra tag counts for ' + key)
        scores[run] = metrics(rows)
        scores[MODEL] = metrics(challenger.values())
        check_metrics(local[run], scores[run], rounded=True)
        for side, model in [('before', run), ('after', MODEL)]:
            check_metrics(result['parts']['all'][side], scores[model])
        interval = result['pairedBootstrap']
        low, high = interval['difference95']['f1']
        require((interval['groups'], interval['draws'], interval['seed']) == (groups, 2000, 1729)
                and -1 <= low <= high <= 1, 'Invalid paired interval')
        check_metrics(result['verdict'], dict(
            higherMicroF1=exact_f1(scores[MODEL]) > exact_f1(scores[run]),
            microF1Change=scores[MODEL]['f1'] - scores[run]['f1'],
            macroF1Change=scores[MODEL]['macroF1'] - scores[run]['macroF1'],
            lower95AboveZero=low > 0))
    best = max(exact_f1(scores[run]) for run in runs)
    replace = exact_f1(scores[MODEL]) > best
    require(summary['higherMicroF1ThanEveryLocalRun'] is replace, 'Incorrect release decision')
    return dict(dataset=dataset, mode='full', clips=clips, labels=len(names),
                microF1={run: scores[run]['f1'] for run in (*runs, MODEL)},
                bestLocalRuns=[run for run in runs if exact_f1(scores[run]) == best], replaceWithAstra=replace)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--checkout', type=Path, help='Also verify the final policy and classifiers on disk')
    parser.add_argument('--extra-run', help='Also require this named local release after phase 5')
    args = parser.parse_args()
    try:
        print(json.dumps(verify_release(args.folder, checkout=args.checkout, extra_run=args.extra_run), indent=2))
    except (ValueError, TypeError, KeyError, OSError) as error:
        parser.error(str(error))
