"""Pair production uploads with frozen, sparse references and blind answers.

Keep graphs and individual decisions in WORK. Only the three files written by
publish() contain public aggregate results. Check their arithmetic without audio
using --verify. See catalog.md for setup and interpretation.
"""
import argparse
from collections import Counter, defaultdict
import csv
import json
import math
from pathlib import Path
import re

from astra import LABELS, digest
from astra_selection import POLICY
from browser_catalog import native
from catalog_listen import PROMPT, REFERENCES, load
from catalog_native import add_names, check_names, name_report, separate_names
from catalog_references import fsd_classes
from catalog_report import MODELS, tag_index
from catalog_score import (ARCHIVE, WEAK, inventory_keys, merged_answers, picker_aliases,
                           score_rows, table, tag_rows)
from catalog_uploads import FIRST, SECOND, check_prefix, group, rank, select
from focused_browser import read_manifest
from verify_astra import BASE, require
from verify_catalog import check_narrower, check_table, parse_counts, recover

PLAN = '774c85b5d658f0575984ae0c2f2cf0106370f4725fda0969e23bbd3a63992063'
ARMS = dict(before=BASE, after=POLICY)
SESSIONS = {'drum-hit': 'hits', 'test-hit': 'hits', 'test-note': 'notes', 'music-clips': 'music'}
COVERAGE = ('clips', 'taggerWindows', 'tails', 'fullMix', 'fusion', 'fullMixWindows', 'fusionWindows',
            'emptyFusionWindows', 'jamendo')


def run_counts(pair):
    """Keep per-panel elapsed time, without pooling the different reference tasks."""
    common = {k: pair['before'][k] for k in COVERAGE}
    require(common == {k: pair['after'][k] for k in COVERAGE}, 'Different model windows')
    return dict(**common, seconds={arm: pair[arm]['seconds'] for arm in ARMS})


def summarize_runs(panels, runs):
    require(set(runs) == {p['name'] for p in panels}, 'Missing timed panel')
    for panel in panels:
        row = runs[panel['name']]
        n = panel['clips']
        require(row['clips'] == n and all(type(row[k]) is int and row[k] >= 0 for k in COVERAGE)
                and row['taggerWindows'] >= n and row['tails'] <= n
                and row['fullMix'] <= row['fullMixWindows'] and row['fullMix'] <= n
                and row['fusion'] <= row['fusionWindows'] and row['fusion'] <= row['jamendo'] <= n
                and row['fusion'] + row['emptyFusionWindows'] >= row['jamendo'], 'Inconsistent model coverage')
        require(row['seconds'].keys() == ARMS.keys() and all(
            type(v) in (int, float) and math.isfinite(v) and v > 0 for v in row['seconds'].values()),
            'Invalid elapsed time')
    elapsed = {k: math.fsum(r['seconds'][k] for r in runs.values()) for k in ARMS}
    totals = {k: sum(r[k] for r in runs.values()) for k in COVERAGE}
    return dict(**totals, seconds=elapsed, relativeTimeChange=elapsed['after'] / elapsed['before'] - 1)


def upload_answers(bundle, paired, signature, policy, aliases, keys, signal):
    """Project classifier aliases first, then add visible, separately measured words."""
    result = native(dict(origin=bundle, labels=bundle['labels']), paired, signature, policy, aliases, keys)
    for uid, tags in result.items():
        words = bundle['labels'][uid]['timbre']
        require(isinstance(words, list) and len(set(words)) == len(words) <= 3 and set(words) <= signal,
                'Invalid timbre evidence')
        tags.update(words)
    return result


def other_suggestions(labels, aliases, keys):
    """Audit the separate suggestion section without calling untested rows predictions."""
    total = dict(clips=len(labels), clipsWithExtras=0, extras=0, extrasOutsidePicker=0, mainOutsidePicker=0)
    for item in labels.values():
        extras = item['extras']
        require(isinstance(extras, list) and len(extras) <= 6 and all(isinstance(t, str) for t in extras),
                'Invalid untested suggestions')
        total['clipsWithExtras'] += bool(extras)
        total['extras'] += len(extras)
        total['extrasOutsidePicker'] += sum(aliases.get(t, t) not in keys for t in extras)
        total['mainOutsidePicker'] += sum(aliases.get(t, t) not in keys for t in item['tags'])
    return total


def check_inputs(clips, rows, keys, bundles):
    ids = [rank(r, 'id') for r in rows]
    require(len(clips) == len(ids) == len(set(ids)) and all(b['labels'].keys() == set(ids) for b in bundles),
            'Missing or repeated upload')
    for clip, row, uid in zip(clips, rows, ids):
        truth = {k: row['labels'].get(k) for k in keys}
        require(clip['id'] == uid and clip['group'] == group(row) and clip['split'] == row['split'] == 'test'
                and clip['provenance']['reference'] == row['dataset'] + ' ' + row['id']
                and clip['truth'] == truth and abs(clip['seconds'] - row['seconds']) < .001,
                'Different clip, group or references')
        require(all(b['labels'][uid]['sha256'] == clip['sha256'] for b in bundles), 'Different upload audio')


def primary_rows(rows, primary):
    chosen = [r for r in rows if primary[r['key']] == r['dataset']]
    require(len(chosen) == len(primary) and {r['key'] for r in chosen} == primary.keys()
            and all(r['positives'] and bool(r['negatives']) != r['dataset'].startswith(WEAK) for r in chosen),
            'Missing primary positive or negative references')
    return chosen


def panel_results(root, panel, keys, aliases, signal, baselines, separate, classes):
    """Bind each set of display decisions to the paired production graphs."""
    name = panel['name']
    signature = panel['manifestSha256']
    manifest = read_manifest(root / name, signature)
    pair = load(root / 'after' / name / 'pair.json')
    evidence = {}
    suggestions = {}
    answers, files = [], []
    for arm, policy in ARMS.items():
        folder = root / arm / name
        bundle = load(folder / 'catalog-evidence.json')
        record = pair[arm]
        require(record['build'] == baselines[arm] and record['clips'] == panel['clips']
                and record['graphSha256'] == digest((folder / 'graph-export.json').read_bytes()),
                'Wrong production build, count or graph')
        answers.append(upload_answers(bundle, record, signature, policy, aliases, keys, signal))
        suggestions[arm] = other_suggestions(bundle['labels'], aliases, keys)
        files.append(bundle)
        evidence[arm] = record['graphSha256']
    check_inputs(manifest['clips'], panel['rows'], keys, files)
    require(pair['before']['coverageDigest'] == pair['after']['coverageDigest'], 'Unpaired model coverage')
    add_names(separate, panel, files, classes)
    evidence['coverage'] = pair['before']['coverageDigest']
    return answers, evidence, suggestions, run_counts(pair)


def score(work):
    root = work / 'catalog-uploads'
    plan = load(root / 'plan.json', PLAN)
    inventory, names = inventory_keys(work)
    require(inventory == load(ARCHIVE / 'inventory.json'), 'Changed sound picker')
    keys, aliases = set(names.values()), picker_aliases(inventory)
    signal = {tag['key'] for tag in inventory['labels'] if tag['signal']}
    selection = select(work)
    panels = selection.pop('panels')
    require(selection == {k: v for k, v in plan.items() if k != 'panels'} and len(panels) == len(plan['panels']),
            'Different upload plan')
    cohorts = {SESSIONS.get(p['dataset'], p['dataset']) for p in panels}
    direct = merged_answers(work, names, sorted(cohorts))
    builds = {arm: load(work / f'browser-{arm}/run.json')['buildSha256'] for arm in ARMS}
    rows, graphs, runs = defaultdict(list), {}, {}
    supplementary = {arm: Counter() for arm in ARMS}
    separate = separate_names(inventory)
    classes = fsd_classes(work, 'eval')
    outputs = defaultdict(lambda: {key: {} for key in MODELS})
    for panel, expected in zip(panels, plan['panels']):
        require({k: v for k, v in panel.items() if k != 'rows'} ==
                {k: v for k, v in expected.items() if k != 'manifestSha256'}, 'Different panel')
        panel['manifestSha256'] = expected['manifestSha256']
        data = panel['dataset']
        (before, after), evidence, suggestions, stats = panel_results(
            root, panel, keys, aliases, signal, builds, separate, classes)
        for arm in ARMS:
            supplementary[arm].update(suggestions[arm])
        graphs[panel['name']] = evidence
        runs[panel['name']] = stats
        for row in panel['rows']:
            uid, code = row['id'], rank(row, 'id')
            rows[data].append(row)
            outputs[data]['before'][uid] = before[code]
            outputs[data]['release'][uid] = after[code]
            outputs[data]['catalog'][uid] = direct[uid]
    datasets, counts = {}, []
    for data in sorted(rows):
        info, tags = score_rows(data, rows[data], outputs[data], {names[label] for label in LABELS})
        counts.extend(tag_rows(data, tags, info))
        datasets[data] = info
    return (dict(planSha256=PLAN, promptSha256=PROMPT, referencesSha256=REFERENCES,
                 builds=builds, graphs=graphs, runs=runs, totals=summarize_runs(panels, runs),
                 untested=supplementary, separateNames=separate, cohorts=datasets), counts)


def read_plan(archive):
    plan = load(archive / 'upload-expanded.json', PLAN)
    check_prefix(plan, load(archive / 'upload-plan.json', FIRST))
    check_prefix(plan, load(archive / 'upload-733.json', SECOND))
    return plan


def index(counts, archive, result):
    plan = read_plan(archive)
    chosen = primary_rows(counts, plan['primary'])
    inventory = load(archive / 'inventory.json')
    sizes = {k: v['clips'] for k, v in result['cohorts'].items()}
    check_names(result['separateNames'], inventory, sizes, result['untested'])
    return (tag_index(chosen, inventory, uploads=plan['clips'])
            + name_report(result['separateNames'], sizes))


def check_evidence(plan, result, mixed):
    def sha(value):
        return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value)

    expected = {arm: mixed[arm]['build'] for arm in ARMS}
    require(all(map(sha, expected.values())) and result['builds'] == expected, 'Different benchmark builds')
    graphs = result['graphs']
    require(graphs.keys() == {p['name'] for p in plan['panels']} and all(
        isinstance(row, dict) and row.keys() == {*ARMS, 'coverage'} and all(map(sha, row.values()))
        for row in graphs.values()), 'Incomplete upload evidence')


def verify(folder, archive=ARCHIVE):
    plan = read_plan(archive)
    original = {tag['key'] for tag in load(archive / 'inventory.json')['labels'] if tag['primary']}
    result = load(folder / 'upload-results.json')
    require(result['planSha256'] == PLAN and result['promptSha256'] == PROMPT
            and result['referencesSha256'] == REFERENCES, 'Different upload plan or prompts')
    check_evidence(plan, result, load(archive.parent / 'browser/mixed.json'))
    require(summarize_runs(plan['panels'], result['runs']) == result['totals'], 'Incorrect import totals')
    waveforms = Counter()
    for panel in plan['panels']:
        waveforms[panel['dataset']] += panel['clips']
    datasets = result['cohorts']
    require(waveforms == {k: v['clips'] for k, v in datasets.items()}, 'Wrong clip count')
    for arm in ARMS:
        other = result['untested'][arm]
        require(other['clips'] == plan['clips'] and 0 <= other['clipsWithExtras'] <= plan['clips']
                and other['clipsWithExtras'] <= other['extras'] <= 6 * other['clipsWithExtras']
                and 0 <= other['extrasOutsidePicker'] <= other['extras'] and other['mainOutsidePicker'] >= 0,
                'Invalid untested suggestion count')
    with (folder / 'upload-tags.csv').open() as f:
        counts = parse_counts(csv.DictReader(f), datasets, set(plan['labels']))
    for data, info in datasets.items():
        weak = data.startswith(WEAK)
        require(info['split'] == 'test' and info['creatorTags'] == weak and 0 < info['groups'] <= info['clips'],
                'Invalid test coverage')
        values = [r for r in counts if r['dataset'] == data]
        tags = {k: recover(values, k) for k in MODELS}
        check_table(info['scores'], tags, weak)
        if data in ('eval', 'transfer'):
            check_narrower(info, tags, original)
    require(index(counts, archive, result) == (folder / 'upload-labels.md').read_text(), 'Different label index')
    return len(plan['labels']), sum(waveforms.values())


def publish(work, output):
    result, counts = score(work)
    text = index(counts, ARCHIVE, result)
    output.mkdir(parents=True, exist_ok=True)
    (output / 'upload-results.json').write_text(json.dumps(result, indent=2, allow_nan=False) + '\n')
    (output / 'upload-tags.csv').write_text(table(counts))
    (output / 'upload-labels.md').write_text(text)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    group_args = parser.add_mutually_exclusive_group(required=True)
    group_args.add_argument('--work', type=Path)
    group_args.add_argument('--verify', action='store_true')
    args = parser.parse_args()
    if args.work:
        publish(args.work, args.output)
    n_tags, n_clips = verify(args.output)
    print(f'Checked {n_tags} tags on {n_clips} paired uploads.')
