"""Audit the public browser summaries without private audio or graphs."""
import argparse
import math
from pathlib import Path
import re

from astra_selection import POLICY
from browser_catalog import PANELS
from catalog_listen import PROMPT, load
from catalog_score import INCUMBENT, SCOPES
from compare import ratio
from verify_astra import BASE, check_metrics, require
from verify_catalog import check_narrower, check_table, parse_counts, recover

CONTROL = '9824ff339699403f4e3aa9ac191c12e80d08e13694e04a99d14bb8ab22ccfb96'
SIZES = dict(mixed=36, controls=54, focused=80)
METRICS = ('tp', 'fp', 'fn', 'precision', 'recall', 'f1', 'macroF1')
FIRST = dict(POLICY, policy='4ac9732f5c370ff1db9831f326502baece68eedfa2511afc1d67b8f43bdd8819')
SHARED = ('browser', 'hardware', 'identityOnnx', 'coverageDigest', 'tagger',
          'taggerWindows', 'tails', 'fullMix', 'fusion', 'fullMixWindows',
          'fusionWindows', 'emptyFusionWindows', 'jamendo')


def arithmetic(row):
    tp, fp, fn = (row[k] for k in ('tp', 'fp', 'fn'))
    require(all(type(count) is int and count >= 0 for count in (tp, fp, fn)), 'Invalid counts')
    check_metrics(row, dict(precision=ratio(tp, tp + fp), recall=ratio(tp, tp + fn),
                            f1=ratio(2 * tp, 2 * tp + fp + fn)))


def matched(expected, actual):
    check_metrics(actual, {k: expected[k] for k in METRICS})
    arithmetic(actual)


def paired(pair, panel, release=POLICY):
    left, right = pair['before'], pair['after']
    for row, model in [(left, BASE), (right, release)]:
        require(all(re.fullmatch('[a-f0-9]{64}', row.get(k, '')) for k in
                    ('build', 'graphSha256', 'coverageDigest')), 'Missing production evidence')
        require(row['manifest'] == PANELS.get(panel, CONTROL) and row['clips'] == SIZES[panel]
                and math.isfinite(row['seconds']) and row['seconds'] > 0 and row['taggerPolicySha256'] == model['policy']
                and all(row['classifiers'][k] == model[k] for k in ('learned', 'shortClip')),
                'Wrong browser cohort or classifier')
        for tier in ('all', 'likely'):
            total = row[tier]['overall']
            arithmetic(total)
            slices = [entry for k, entry in row[tier].items() if k != 'overall']
            for entry in slices:
                arithmetic(entry)
            require(sum(s['clips'] for s in slices) == row['clips']
                    and all(sum(s[k] for s in slices) == total[k] for k in ('tp', 'fp', 'fn', 'tn', 'unknown')),
                    'Unmatched slices')
    require(all(left[k] == right[k] for k in SHARED)
            and all(left['classifiers'][k] == right['classifiers'][k] for k in ('fullMix', 'prompts')),
            'Different browser, coverage or shared assets')
    check_metrics(pair, dict(relativeTimeChange=right['seconds'] / left['seconds'] - 1))


def compare_first(first, latest, panel):
    """An earlier candidate was timed in the opposite order on the same baseline."""
    paired(first, panel, FIRST)
    keys = SHARED + ('build', 'policy', 'classifiers', 'all', 'likely')
    require(all(first['before'][k] == latest['before'][k] for k in keys),
            'Different baseline between rounds')
    require(first['after']['classifiers'] == latest['after']['classifiers'],
            'Different fitted weights between rounds')


def rejected_controls(rejected, repeat):
    """Check the saved warm-up failure independently from the two clean runs."""
    for arm in ('before', 'after'):
        trial, control = rejected[arm], repeat[arm]
        require(trial['build'] == control['build'] and trial['manifest'] == control['manifest'] == CONTROL
                and trial['policy'] == control['taggerPolicySha256'] and trial['complete'] == SIZES['controls']
                and re.fullmatch('[a-f0-9]{64}', trial['graph'])
                and math.isfinite(trial['seconds']) and trial['seconds'] > 0, 'Wrong repeated control')
        require(len(trial['failed']) == int(arm == 'after') < trial['requestCount']
                and all(row['kind'] == 'warm' and 0 < row['ms'] <= 1000 * trial['seconds']
                        for row in trial['failed']), 'Incorrect warm-up failure record')
        check_metrics(trial, {k: control['all']['overall'][k] for k in ('tp', 'fp', 'fn', 'f1')})
    ratio_time = rejected['after']['seconds'] / rejected['before']['seconds']
    check_metrics(rejected, dict(relativeTimeChange=ratio_time - 1))


def same_run(panel, source, row):
    require(source['cohort'] == panel and source['manifestSha256'] == row['manifest']
            and source['buildSha256'] == row['build'] and source['displayPolicy'] == row['policy']
            and source['model'] == 'openai/gpt-6.3-astra' and source['source'] == 'agents'
            and all(source[k] == row[k] for k in ('graphSha256', 'classifiers', 'taggerPolicySha256')),
            'Results belong to different runs')


def assisted(panel, result, row):
    same_run(panel, result, row)
    for part, data in result['parts'].items():
        total = row['all']['overall' if part == 'all' else part]
        matched(total, data['local'])
        updated = data['assisted']
        arithmetic(updated)
        require(total['tp'] + total['fn'] == updated['tp'] + updated['fn'], 'Different positives')
        if part == 'all':
            changes = result['changes']
            for key, field in [('tp', 'truePositives'), ('fp', 'falsePositives')]:
                require(total[key] + changes[field + 'Added'] - changes[field + 'Removed'] == updated[key],
                        'Incorrect reviewed count')


def direct(panel, pair, report, expanded, inventory):
    same_run(panel, report, pair['after'])
    require(set(report['primaryScope']) == INCUMBENT and report['labels'] == 44, 'Different switch')
    require(expanded['promptSha256'] == PROMPT and expanded['manifestSha256'] == PANELS[panel]
            and expanded['graphs'] == [pair[arm]['graphSha256'] for arm in ('before', 'after')]
            and expanded['clips'] == SIZES[panel] and expanded['cohort'] == panel, 'Different expanded evidence')
    local, primary = (report['comparisons'][k] for k in ('local', 'primary'))
    require(primary['coverage']['astra'] == SIZES[panel] and not primary['coverage']['localOnly'],
            'Incomplete blind responses')
    matched(pair['after']['all']['overall'], local['all'])
    matched(pair['after']['likely']['overall'], local['reliableOnly'])
    keys = {r['key'] for r in inventory['labels']}
    counts = parse_counts(expanded['labels'], {'eval': expanded}, keys)
    tags = {k: recover(counts, k) for k in SCOPES}
    check_table(expanded['scores'], tags)
    check_narrower(expanded, tags, {r['key'] for r in inventory['labels'] if r['primary']})
    for key, reference in [('before', pair['before']['all']['overall']),
                           ('release', local['all']), ('incumbent', primary['all'])]:
        matched(reference, expanded['original44'][key])


def verify(root):
    catalog, browser = root / 'catalog', root / 'browser'
    inventory = load(catalog / 'inventory.json')
    builds = {}
    for panel in SIZES:
        pair = load(browser / (panel + '.json'))
        paired(pair, panel)
        if panel == 'controls' and (browser / 'rejected-controls.json').is_file():
            rejected_controls(load(browser / 'rejected-controls.json'), pair)
        if (browser / 'first').exists():
            first = load(browser / 'first' / (panel + '.json'))
            compare_first(first, pair, panel)
            build = first['after']['build']
            require(builds.setdefault('first', build) == build, 'First build changed between panels')
        for arm in ('before', 'after'):
            run = pair[arm]
            require(builds.setdefault(arm, run['build']) == run['build'], 'Build changed between panels')
            if panel != 'focused':
                assisted(panel, load(browser / f'assisted-{arm}-{panel}.json'), run)
        if panel != 'controls':
            direct(panel, pair, load(browser / f'primary-{panel}.json'),
                   load(catalog / f'browser-{panel}.json'), inventory)
    return builds


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    print('Verified three browser comparisons', verify(parser.parse_args().root))
