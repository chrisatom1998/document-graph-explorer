"""Recompute direct and combined model choices from the two published reports.

Run after verify_astra.py. The primary cohort decides the direct comparison.
The additional cohort tests whether either combined strategy replicates.
"""
import argparse
import json
from pathlib import Path

from astra import MODEL, digest, unique_fields
from astra_selection import POLICY, load_selection
from compare import COUNTS, metrics
from verify_astra import check_metrics, counts, exact_f1, require, table, verify_cohort

# Counts fixed from the two input manifests before the second comparison.
PARTS = {'eval': dict(oneShots=72, shortSamples=710, medium=620),
         'transfer': dict(oneShots=98, shortSamples=521, medium=574)}
# Conservative sensitivity analysis only. Source: scripts/tag-baseline/summarize.py
# FSD50K_EVAL_LEAK with both guitars merged and vocal gasp mapped to breath.
PREVIOUS = {'accordion', 'guitar', 'cowbell', 'crash cymbal', 'drums', 'gong', 'kick',
            'mallet instrument', 'organ', 'piano', 'rain ambience', 'siren', 'strings', 'breath',
            'vocal laugh', 'water ambience', 'whisper', 'whoosh'}


def decide(direct, first, second):
    """Apply the order in release.md with exact counts, including the 25% FP target."""
    def replicated(key):
        return all(exact_f1(r[key]) > exact_f1(r['release']) for r in (first, second))

    if direct:
        return 'all'
    if replicated('bySound') and 4 * first['bySound']['fp'] <= 3 * first['before']['fp']:
        return 'bySound'
    if replicated('keepUnder10Local'):
        return 'keepUnder10Local'
    return 'local'


def sum_counts(rows):
    return {k: sum(r[k] for r in rows) for k in COUNTS}


def cohort(folder, dataset, selected, checkout):
    primary = verify_cohort(folder, dataset, checkout=checkout, extra_run='release')
    clips = primary['clips']
    stem = 'astra' if dataset == 'eval' else 'astra-transfer'
    report = json.loads((folder / (stem + '.json')).read_text(), object_pairs_hook=unique_fields)
    by_sound = report['bySound']
    local = report['comparisons']['release']
    duration = local['keepUnder10Local']
    require(local['localPolicy'] == POLICY and by_sound['selected'] == selected
            and by_sound['selectionSha256'] == digest((folder / 'selection.json').read_bytes()),
            'Different release, development report or label choices')
    sizes = PARTS[dataset]
    require(duration['astraClips'] == sizes['medium'] and sum(sizes.values()) == clips,
            'Duration scope differs')
    path = folder / (stem + '-tags.csv')
    all_rows = table(path, dataset, clips, paired=True, tagged=True)
    by_part = {part: table(path, dataset, size, paired=True, tagged=True, part=part)
               for part, size in sizes.items()}
    require(all(rows.keys() == all_rows.keys() for rows in by_part.values()), 'Unmatched duration rows')
    rows = {k: {} for k in [*report['comparisons'], MODEL, 'keepUnder10Local', 'bySound']}
    for (run, tag), row in all_rows.items():
        label = tag.split(':', 1)[1]
        rows[run][label] = counts(row, clips, 'before_')
        if run != 'release':
            continue
        rows[MODEL][label] = counts(row, clips, 'after_')
        rows['bySound'][label] = rows[MODEL if label in selected else run][label]
        chosen = []
        for model, prefix in [(run, 'before_'), (MODEL, 'after_')]:
            totals = []
            for part, size in sizes.items():
                values = counts(by_part[part][run, tag], size, prefix)
                totals.append(values)
                if (part == 'medium') == (model == MODEL):
                    chosen.append(values)
            require(sum_counts(totals) == rows[model][label], 'Inconsistent duration counts')
        rows['keepUnder10Local'][label] = sum_counts(chosen)
    scores = {name: metrics(tags.values()) for name, tags in rows.items()}
    check_metrics(by_sound['parts']['all']['before'], scores['release'])
    check_metrics(by_sound['parts']['all']['after'], scores['bySound'])
    check_metrics(duration['scores'], scores['keepUnder10Local'])
    sensitivity = {name: metrics([row for tag, row in tags.items() if tag not in PREVIOUS])
                   for name, tags in rows.items()}
    return dict(directWin=primary['replaceWithAstra'], scores=scores, excludingHistoricalLabels=sensitivity)


def verify(folder, checkout=None):
    selected = load_selection(folder / 'selection.json')
    reports = {d: cohort(folder, d, selected, checkout) for d in PARTS}
    first, second = reports['eval'], reports['transfer']
    choice = decide(first['directWin'], first['scores'], second['scores'])
    policy = dict(method=choice, labels=selected if choice == 'bySound' else [])
    if checkout:
        path = checkout / 'src/audio/astraPolicy.json'
        require(json.loads(path.read_text(), object_pairs_hook=unique_fields) == policy,
                'Application default differs from model comparison')
    return dict(afterConsent=policy, cohorts=reports, excludedFromSensitivity=sorted(PREVIOUS))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--checkout', type=Path, help='Check application defaults and classifier hashes')
    args = parser.parse_args()
    print(json.dumps(verify(args.folder, args.checkout), indent=2, allow_nan=False))
