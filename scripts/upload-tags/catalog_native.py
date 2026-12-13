"""Count exact recognition entries that have no matching DJ picker identity.

These counts say which names actually appeared in the two sections of a
production upload. They do not grade the underlying logits or equate a broad
instrument family with the corresponding individual instruments.
"""
from collections import Counter

from catalog_uploads import rank
from verify_astra import require

# Only use exact FSD50K classes. In particular "bass" does not imply bass
# guitar, a chime does not imply a bell, and a role is not an instrument.
FSD_NAMES = {
    'source:bass drum': 'Bass_drum',
    'source:bowed string instrument': 'Bowed_string_instrument',
    'source:brass instrument': 'Brass_instrument',
    'source:chime': 'Chime',
    'source:drum': 'Drum',
    'source:drum kit': 'Drum_kit',
    'source:keyboard (musical)': 'Keyboard_(musical)',
    # AST and fusion spell the same visible label differently. Audit both
    # raw keys separately against the same reference. Never sum their rows.
    'source:mallet percussion': 'Mallet_percussion',
    'source:mallet_percussion': 'Mallet_percussion',
    'source:marimba / xylophone': 'Marimba_and_xylophone',
    'source:plucked string instrument': 'Plucked_string_instrument',
    'source:rattle (instrument)': 'Rattle_(instrument)',
    'source:snare drum': 'Snare_drum',
    'source:wind instrument / woodwind instrument': 'Wind_instrument_and_woodwind_instrument',
    'vocal:singing': 'Singing',
    'vocal:speech': 'Speech',
}
COHORTS = ('eval', 'transfer')
ARMS = ('before', 'after')


def separate_names(inventory):
    outside = {v['key'] for v in inventory['recognition'] if v['pickerKey'] is None}
    require(len(outside) == 49 and FSD_NAMES.keys() <= outside, 'Different recognition keys')
    return {key: dict(before=Counter(main=0, extra=0), after=Counter(main=0, extra=0),
                      references={c: dict(positive=0, before=Counter(tp=0, fp=0), after=Counter(tp=0, fp=0))
                                  for c in COHORTS} if key in FSD_NAMES else {}) for key in sorted(outside)}


def add_names(names, panel, files, classes):
    """Use the already paired, checked browser decisions. Count each key once per clip and section."""
    cohort = panel['dataset']
    require(len(files) == 2, 'Expected two imports')
    for row in panel['rows']:
        uid = rank(row, 'id')
        known = cohort in COHORTS
        if known:
            prefix, _, ident = row['id'].partition(':')
            require(prefix == 'fsd50k-eval' and ident in classes, 'Wrong FSD50K upload')
            positive = {key for key, label in FSD_NAMES.items() if label in classes[ident]}
            for key in positive:
                names[key]['references'][cohort]['positive'] += 1
        for arm, file in zip(ARMS, files):
            output = file['labels'][uid]
            for section, field in [('main', 'tags'), ('extra', 'extras')]:
                for key in names.keys() & set(output[field]):
                    names[key][arm][section] += 1
                    if known and section == 'main' and key in FSD_NAMES:
                        names[key]['references'][cohort][arm]['tp' if key in positive else 'fp'] += 1


def check_names(names, inventory, sizes, totals):
    template = separate_names(inventory)
    require(template.keys() == names.keys(), 'Missing recognition entry')
    for key, item in names.items():
        refs = item['references']
        require(refs.keys() == template[key]['references'].keys(), 'Different reference mapping')
        for arm in ARMS:
            main, extra = item[arm]['main'], item[arm]['extra']
            require(all(type(v) is int and 0 <= v <= totals[arm]['clips'] for v in [main, extra]),
                    'Invalid name count')
            predicted = 0
            for cohort, counts in refs.items():
                pos, tp, fp = counts['positive'], counts[arm]['tp'], counts[arm]['fp']
                require(all(type(v) is int for v in [pos, tp, fp]) and 0 <= tp <= pos <= sizes[cohort]
                        and 0 <= fp <= sizes[cohort] - pos, 'Invalid name references')
                predicted += tp + fp
            require(predicted <= main, 'More matches than displayed names')
    for arm in ARMS:
        for section, total in [('main', 'mainOutsidePicker'), ('extra', 'extrasOutsidePicker')]:
            require(sum(row[arm][section] for row in names.values()) <= totals[arm][total],
                    'More names than outside-picker entries')


def name_report(names, sizes):
    lines = [
        '', '## Recognition entries outside the DJ picker', '',
        'The 49 recognition keys use 46 distinct display names. Counts show how often an exact entry appeared '
        'in the main list or among the untested suggestions across the uploads. Related tags can appear under '
        'other names. A zero here does not establish that the model missed a sound.', '',
        '| Exact entry | Main before | Main after | Untested before | Untested after |',
        '| --- | ---: | ---: | ---: | ---: |',
    ]
    for key, row in names.items():
        values = [str(row[a][k]) for k in ('main', 'extra') for a in ARMS]
        lines.append('| ' + ' | '.join([key, *values]) + ' |')
    lines.extend([
        '', '### Exact entries with matching FSD50K references', '',
        f"These checks use the {sizes['eval']} primary and {sizes['transfer']} additional FSD50K uploads. "
        'Each cell shows the number of matching main entries followed by unmatched main entries. '
        'The two mallet percussion spellings use the same references. Count those annotations once. '
        'A clip tagged kick can satisfy the DJ test while contributing no exact bass drum entry here. '
        'Several of the terms cannot appear in an automatic main tag. '
        'The counts test the wording in the interface. They do not measure individual detector accuracy. '
        'Astra used the DJ vocabulary, so there is no comparison for these terms.', '',
        '| Entry | References | Positives | Before, matched / unmatched | After, matched / unmatched |',
        '| --- | --- | ---: | ---: | ---: |',
    ])
    for key, item in names.items():
        for cohort in COHORTS:
            if cohort not in item['references']:
                continue
            r = item['references'][cohort]
            values = [f"{r[a]['tp']} / {r[a]['fp']}" for a in ARMS]
            source = 'Primary' if cohort == 'eval' else 'Additional'
            lines.append('| ' + ' | '.join([key, source, str(r['positive']), *values]) + ' |')
    return '\n'.join(lines) + '\n'
