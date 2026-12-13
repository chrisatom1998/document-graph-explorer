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


def tag_index(rows, inventory, *, uploads=False):
    eligible = defaultdict(list)
    for r in rows:
        if r['split'] == 'test' and r['catalog_tp'] is not None and r['positives'] > 0:
            eligible[r['key']].append(r)
    labels = inventory['labels']
    lines = [
        '# Real browser uploads for all 172 sound tags', '',
        'We imported the same 649 files on each production build. Before and Local show the original and revised '
        'automatic results. These include the nine rule-based character descriptors from the separate sound line. '
        'Astra is the earlier blind 172-tag listening test on the same recordings. It received no filenames '
        'or local suggestions. The listening copies of six clips under 100 ms included trailing silence.', '',
        'We selected recordings by reference label to cover rare sounds. This is a diagnostic on existing test audio. '
        'Each row keeps the reference source chosen for the [full test](labels.md), even when another source has '
        'more examples in this subset. See [all counts by source](upload-tags.csv) and the [upload plan](upload-plan.json).', '',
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
