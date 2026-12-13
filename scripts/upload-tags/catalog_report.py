"""Build a readable per-tag index from published test counts, without pooling unlike references."""
from collections import defaultdict
from fractions import Fraction

NAMES = {
    'eval': 'FSD50K', 'transfer': 'FSD50K additional', 'orchestra-test': 'Acoustic controls',
    'test-hit': 'Note crops', 'test-note': 'Full notes', 'music-clips': 'Stem edits',
    'drum-hit': 'Drum pack', 'synthetic-test': 'Generated', 'extra-test': 'New creators',
    'freesound-test': 'Creator tags', 'rare-test': 'Additional creator tags',
    'short-test': 'Additional short recordings',
    'media-test': 'Vinyl and radio noise',
    'solos-test': 'Instrument solos',
    'hits-test': 'Conga and clave',
    'ensemble-test': 'Choir and solo voice',
    'pedals-test': 'Guitar effects',
    'producer-test': 'Producer recordings',
    'voices-test': 'Voice and instrument comparisons',
    'keys-test': 'Steelpan, bowls and air horns',
    'melodies-test': 'Melody excerpts',
    'winds-test': 'Saxophones and whistling',
    'strings-test': 'Plucked strings and lamellophones',
    'percussion-test': 'Cymbals and hand drums',
}
GROUPS = {'source': 'Sound sources', 'production': 'Production', 'character': 'Character'}
MODELS = ('before', 'release', 'catalog')


def rank_reference(r):
    # The order never depends on any system's output.
    key = r['dataset']
    generated = key == 'synthetic-test'
    positive_only = not r['negatives']
    return (generated, positive_only, -r['positives'], -r['negatives'], key)


def one_score(r, model, recovery):
    tp, fp, fn = (r[model + '_' + k] for k in ('tp', 'fp', 'fn'))
    if recovery:
        return f'{tp}/{r["positives"]}'
    return f'{float(Fraction(2 * tp, 2 * tp + fp + fn)):.1%}'


def compare_labels(rows):
    """Use the same source as the index. Compare exact fractions before rounding for display."""
    def value(row, model):
        tp = row[model + '_tp']
        if not row['negatives']:
            return Fraction(tp, row['positives'])
        return Fraction(2 * tp, tp + row['positives'] + row[model + '_fp'])

    def compare(group, other):
        changes = [value(r, 'release') - value(r, other) for r in group]
        return [sum(x > 0 for x in changes), changes.count(0), sum(x < 0 for x in changes)]

    matched = [r for r in rows if r['negatives']]
    supported = [r for r in matched if min(r['positives'], r['negatives'], r['positiveGroups']) >= 5]
    creator = [r for r in rows if not r['negatives']]
    groups = [('F1, recorded positives and negatives', matched), ('F1, higher support subset', supported),
              ('Recall, creator positives only', creator)]
    return [(name, len(group), *compare(group, 'before'), *compare(group, 'catalog')) for name, group in groups]


def tag_index(rows, inventory, *, uploads=0):
    eligible = defaultdict(list)
    for r in rows:
        if r['split'] == 'test' and r['catalog_tp'] is not None and r['positives'] > 0:
            eligible[r['key']].append(r)
    labels = inventory['labels']
    lines = [
        '# Real browser uploads for all 172 sound tags', '',
        f'We imported the same {uploads} files on each production build. Before and Local show the original and revised '
        'automatic results. These include the nine rule-based character descriptors from the separate sound line. '
        'Astra uses earlier blind agent judgments on the same recordings, with no filenames or local suggestions. '
        'We did not make live API calls. The listening copies of six clips under 100 ms included trailing silence. '
        'The listeners heard 64 copies at their native 16 kHz. The rest and the app’s direct route use 44.1 kHz.', '',
        'We selected recordings by reference label to cover rare sounds. This is a diagnostic on existing test audio. '
        'Each row keeps the reference source chosen for the [full test](labels.md), even when another source has '
        'more examples in this subset. The [expanded plan](upload-expanded.json) keeps the first 649 files from '
        'the [original plan](upload-plan.json). See [all counts by source](upload-tags.csv).', '',
        'Percentages show F1 on labeled positives and negatives. Fractions show the number of listed creator tags '
        'recovered. Missing creator tags are unknown. Groups count distinct source identifiers with positives. '
        'Many rows use only a few examples or one source. Differences in those rows need further testing.', '',
    ] if uploads else [
        '# All sound tags', '',
        'The app offers 172 distinct sound tags after merging aliases. The 44 in the first experiment '
        'were a subset. This index covers the full picker, including search-only choices.', '',
        'Each row shows one test reference. We prefer recorded examples with both positive and negative '
        'labels, then recorded examples with positive tags only, then generated examples. Within each type '
        'we use the source with the most positive examples. We choose the row without looking at predictions. '
        '[All counts by source](tags.csv) and [reference coverage](coverage.csv) include every other source.', '',
        'Percentages are per-label F1. Fractions show listed tags recovered on positive-only evidence. '
        'The denominator in a fraction is the number of known examples. A missing label in a creator’s tags '
        'gives no evidence of absence. Generated controls have known properties but cannot show performance '
        'on uploaded recordings. The Groups column counts distinct uploaders, performers, instruments or source '
        'collections among positives. For example, ten notes on one banjo count as one group.', '',
        'Before and Local use the original and revised local classifiers. Astra uses the direct 172-tag prompt. '
        'This table describes testing. The [selection protocol](../../../../scripts/upload-tags/catalog.md) '
        'determines which tags can replace local estimates after consent.', '',
    ]
    selected = [min(pool, key=rank_reference) for pool in eligible.values()]
    lines.extend([
        '## How often the local model scored higher', '',
        'Each label counts once in its row. The higher support subset requires at least five positives, '
        'five negatives and five positive source groups in the reference shown below. A different source '
        'for the same label may also qualify. Ties use unrounded values. These counts describe the chosen '
        'examples and do not weight labels by how often people upload them.', '',
        '| Measure | Labels | Local above before | Tied | Below | Local above Astra | Tied | Below |',
        '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ])
    for row in compare_labels(selected):
        lines.append('| ' + ' | '.join(map(str, row)) + ' |')
    lines.append('')
    for group, title in GROUPS.items():
        entries = sorted((t for t in labels if t['group'] == group), key=lambda t: t['shown'])
        lines.extend([
            f'## {title} ({len(entries)})', '',
            '| Tag | Test source | Positive | Groups | Negative | Before | Local | Astra |',
            '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
        ])
        for item in entries:
            name = item['shown']
            if name != item['label']:
                name += ' (' + item['label'] + ')'
            pool = eligible[item['key']]
            if not pool:
                lines.append(f'| {name} | No paired positives | — | — | — | — | — | — |')
                continue
            r = min(pool, key=rank_reference)
            recovery = not r['negatives']
            columns = [name, NAMES[r['dataset']], str(r['positives']),
                       str(r['positiveGroups']), str(r['negatives'] or '—')]
            columns.extend(one_score(r, m, recovery) for m in MODELS)
            lines.append('| ' + ' | '.join(columns) + ' |')
        lines.append('')
    return '\n'.join(lines)
