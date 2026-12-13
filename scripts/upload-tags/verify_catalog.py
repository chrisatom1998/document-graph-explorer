"""Recompute scores and the full-catalog decision from public aggregate counts.

The held-out decisions and matching are verified separately by catalog_score.py.
No audio is needed to audit the arithmetic or compare the old decision scope.
"""
import argparse
import csv
import json
import re
from collections import defaultdict
from pathlib import Path

from astra import BATCH_SIZE, HIT_SETS, LABELS
from catalog_listen import FLAC, PROMPT, REFERENCES, SETS, WAV, load
from catalog_report import tag_index
from catalog_score import FSD, INCUMBENT, SCOPES, WEAK, choose_policy, coverage, pick_label, summarize, table
from verify_astra import check_metrics, require


def parse_counts(lines, datasets, universe):
    rows = []
    seen = set()
    for line in lines:
        dataset = line['dataset']
        key = line['key']
        require(dataset in datasets and key in universe and (dataset, key) not in seen, 'Unexpected or repeated tag')
        seen.add((dataset, key))
        data = datasets[dataset]
        require(line['split'] == data['split'] in ('test', 'dev'), 'Invalid reference split')
        row = {k: v if k in ('dataset', 'split', 'key') else int(v) if v not in ('', None) else None
               for k, v in line.items()}
        pos, neg, groups = (row[k] for k in ('positives', 'negatives', 'positiveGroups'))
        require(all(isinstance(n, int) for n in (pos, neg, groups)) and
                0 < pos + neg <= data['clips'] and pos >= 0 and neg >= 0 and
                0 <= groups <= min(pos, data['groups']) and bool(pos) == bool(groups), 'Invalid reference support')
        for run in SCOPES:
            tp, fp, fn = (row[run + '_' + k] for k in ('tp', 'fp', 'fn'))
            if run not in data['scores']:
                require(tp is None and fp is None and fn is None, 'Unmeasured system')
                continue
            require(isinstance(tp, int) and isinstance(fn, int) and tp >= 0 and fn >= 0 and
                    tp + fn == pos, 'Invalid positive count')
            if dataset.startswith(WEAK):
                require(fp is None and neg == 0, 'Unknown creator tags must stay unscored')
            else:
                require(isinstance(fp, int) and 0 <= fp <= neg, 'Invalid extra tag count')
        rows.append(row)
    return rows


def recover(rows, run):
    return {r['key']: dict(tp=r[run + '_tp'], fn=r[run + '_fn'], fp=r[run + '_fp'] or 0,
                           positives=r['positives'], negatives=r['negatives'], positiveGroups=r['positiveGroups'])
            for r in rows}


def check_table(scores, reconstructed, weak=False):
    require(scores.keys() == reconstructed.keys(), 'Missing result')
    for name, tags in reconstructed.items():
        values = scores[name]
        recomputed = summarize(dict(tags=tags, outputTags=values['outputTags'],
                                    unknownPredictions=values['unknownPredictions']), weak)
        require(values.keys() == recomputed.keys() and values['unknownPredictions'] >= 0, 'Unexpected metric')
        check_metrics(values, recomputed)


def verify_selection(catalog, answers, reconstructed, result):
    d = load(catalog / 'selection.json')
    require(d['promptSha256'] == PROMPT and d['referenceSha256'] == REFERENCES
            and d['answersSha256'] == answers['tune'] and d['tags'] == reconstructed
            and d['support'] == result['cohorts']['tune']
            and d['local'] == result['fingerprints']['tune'], 'Development evidence changed')
    selected = sorted(k for k in d['tags']['catalog']
                      if pick_label(k, {model: v[k] for model, v in reconstructed.items()}))
    require(selected == d['selected'] == result['development'], 'Different development choice')
    return set(selected)


def check_sessions(sessions, datasets):
    grouped = {name: (name,) for name in (*FSD, *FLAC)}
    grouped.update(WAV, music=('music-clips',), hits=tuple(HIT_SETS))
    paired = {ds for group in grouped.values() for ds in group}
    require(sessions.keys() == grouped.keys() and datasets.keys() == paired | {'test-solo', 'bass-hit'},
            'Missing or unexpected cohort')
    for name, sources in grouped.items():
        entry = sessions[name]
        n = sum(datasets[s]['clips'] for s in sources)
        require(entry['clips'] == n and 0 < entry['groups'] <= entry['batches'] <= n <= BATCH_SIZE * entry['batches'],
                'Wrong session size')
    for name, data in datasets.items():
        dev = name == 'tune' or name.startswith('valid-') or name.endswith('-dev')
        require(data['split'] == ('dev' if dev else 'test') and 0 < data['groups'] <= data['clips'],
                'Wrong split or group count')
        require(('catalog' in data['scores']) == (name in paired), 'Wrong paired scope')


def check_narrower(info, tags, primary):
    require(len(tags['release']) == 61 and primary <= tags['release'].keys(), 'Missing FSD tags')
    original = info['original44']
    check_table(original, {run: {k: v for k, v in data.items() if k in primary} for run, data in tags.items()})
    require(all(row['unknownPredictions'] == 0 for row in original.values()), 'Incomplete primary labels')


def check_short(info, tags, primary, dataset='short-test'):
    subset = info['strict' if dataset == 'short-test' else 'oneShots']
    require(0 < subset['groups'] <= subset['clips'] < info['clips'] and subset['groups'] <= info['groups']
            and subset['split'] == 'test' and not subset['creatorTags'], 'Invalid short subset')
    rows = parse_counts(subset['labels'], {dataset: subset}, tags['release'])
    grouped = {arm: recover(rows, arm) for arm in tags}
    check_table(subset['scores'], grouped)
    check_narrower(subset, grouped, primary)
    for arm, results in grouped.items():
        for key, counts in results.items():
            full = tags[arm][key]
            require(all(v <= full[k] for k, v in counts.items())
                    and counts['negatives'] - counts['fp'] <= full['negatives'] - full['fp'],
                    'Short subset exceeds parent counts')


def verify(directory, checkout=None, *, main_only=False):
    sessions = load(directory / 'sessions.json')
    answers = load(directory / 'answers.json')
    inventory = load(directory / 'inventory.json')
    keys = {r['key'] for r in inventory['labels']}
    primary = {r['key'] for r in inventory['labels'] if r['primary']}
    require(len(keys) == len(inventory['labels']) == 172 and len(primary) == len(LABELS)
            and {t.split(':', 1)[1] for t in primary} == set(LABELS),
            'Invalid catalog or missing primary labels')
    digest = re.compile('[0-9a-f]{64}')
    require((set(FSD) <= answers.keys() if main_only else answers.keys() == set(SETS) == sessions.keys())
            and all(digest.fullmatch(v) for v in answers.values())
            and all(digest.fullmatch(row['lockSha256']) for row in sessions.values()), 'Incomplete listening records')
    result = load(directory / 'results.json')
    datasets = result['cohorts']
    require(result['fingerprints'].keys() == datasets.keys(), 'Missing source fingerprints')
    if not main_only:
        check_sessions(sessions, datasets)
        content = load(directory / 'audio.json')
        require(content.keys() == datasets.keys() and all(digest.fullmatch(v) for v in content.values()),
                'Missing portable audio fingerprints')
        manifests = load(directory / 'manifests.json')
        require(set(FLAC) == manifests.keys() and all(digest.fullmatch(v) for v in manifests.values()),
                'Incomplete paired data')
    prior = load(directory.parent / 'routing.json')
    with (directory / 'tags.csv').open(newline='') as f:
        rows = parse_counts(csv.DictReader(f), datasets, keys)
    by_dataset = defaultdict(list)
    for r in rows:
        by_dataset[r['dataset']].append(r)
    require(datasets.keys() == by_dataset.keys(), 'Missing tag counts')
    counts = {}
    for name, info in datasets.items():
        arms = SCOPES if name in FSD else ['before', 'release']
        if name not in FSD and name not in ('test-solo', 'bass-hit'):
            arms = arms + ['catalog']
        require(info['creatorTags'] == name.startswith(WEAK), 'Inconsistent source type')
        if name in FSD or name in FLAC:
            require(info['clips'] == sessions[name]['clips'], 'Wrong session size')
        per_arm = {arm: recover(by_dataset[name], arm) for arm in arms}
        check_table(info['scores'], per_arm, info['creatorTags'])
        counts[name] = per_arm
    selected = verify_selection(directory, answers, counts['tune'], result)
    if not main_only:
        check_narrower(datasets['short-test'], counts['short-test'], primary)
        check_short(datasets['short-test'], counts['short-test'], primary)
    for name in FSD:
        tags = counts[name]
        check_narrower(datasets[name], tags, primary)
        for key in tags['release']:
            require(tags['selected'][key] == tags['catalog' if key in selected else 'release'][key],
                    'Different development routing')
            if key not in INCUMBENT:
                require(tags['incumbent'][key] == tags['release'][key], 'Changed incumbent')
        original = datasets[name]['original44']
        if name != 'tune':
            check_short(datasets[name], tags, primary, name)
            shots = datasets[name]['oneShots']
            narrow = load(directory.parent / ('astra.json' if name == 'eval' else 'astra-transfer.json'))
            require(shots['clips'] == {'eval': 72, 'transfer': 98}[name], 'Different one-shot sample')
            for arm in ('before', 'release', 'incumbent'):
                check_metrics(original[arm], prior['cohorts'][name]['scores']['bySound' if arm == 'incumbent' else arm])
                reference = (narrow['bySound']['parts']['oneShots']['after'] if arm == 'incumbent' else
                             narrow['comparisons'][arm]['parts']['oneShots']['before'])
                check_metrics(shots['original44'][arm], reference)
    verdict = choose_policy(*(datasets[ds] for ds in FSD))
    labels = (INCUMBENT if verdict == 'incumbent' else selected if verdict == 'selected' else
              {k for k, r in counts['tune']['catalog'].items()
               if r['positives'] and r['negatives'] and not k.endswith(':phone ring')})
    require(result['choice'] == verdict and result['labels'] == sorted(labels), 'Wrong model choice')
    expected = table(coverage(rows, inventory))
    require((directory / 'coverage.csv').read_text() == expected, 'Inconsistent catalog coverage')
    if not main_only:
        require((directory / 'labels.md').read_text() == tag_index(rows, inventory), 'Inconsistent per-label table')
    if checkout:
        expected_policy = prior['afterConsent'] if verdict == 'incumbent' else {
            'method': 'catalog', 'labels': sorted(k.split(':', 1)[1] for k in labels)}
        require(load(checkout / 'src/audio/astraPolicy.json') == expected_policy, 'App policy differs from report')
    return {'choice': verdict, 'labels': sorted(labels), 'vocabulary': len(keys), 'cohorts': len(datasets)}


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('directory', type=Path, help='The catalog subfolder of the evaluation report')
    cli.add_argument('--checkout', type=Path, help='Also verify the current application policy')
    print(json.dumps(verify(**vars(cli.parse_args())), indent=2))
