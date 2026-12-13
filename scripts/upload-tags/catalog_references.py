"""Expand sparse references for the catalog without consulting any model decisions.

Run python scripts/upload-tags/catalog_references.py WORK after catalog.mjs,
notes.py, instruments.py, drums.py, drum_validation.py, bass.py, songs.py and
the three FSD50K preparations. Keep meta/{valid,test}-notes.json from the
official nsynth-{valid,test}/examples.json, or keep the original tarballs.
Only the aggregate coverage.json may be shared. items.json includes IDs
and artist names and stays beside the input manifests outside Git.

Missing means unjudged, including confusable sounds in the source metadata.
Scores from different sources or related crops must be reported separately.
This is a coverage diagnostic. Several existing heads have historical exposure
to these sources, notably the phone ring head trained on FSD50K eval.
"""
import argparse
import csv
import hashlib
import json
import math
import sys
import tarfile
from collections import Counter
from pathlib import Path

from astra import LABELS, unique_fields
from verify_astra import require

_original_path = sys.path[:]
try:
    sys.path[:0] = [str(Path(__file__).resolve().parents[1] / folder) for folder in ('tag-baseline', 'audio-model')]
    from build_set import FSD50K, label_tags
    from fsd50k_extra import labels_for
    from labelmap import NSYNTH_QUALITIES, nsynth_labels
finally:
    sys.path[:] = _original_path

FSD = {'tune': 'dev', 'eval': 'eval', 'transfer': 'eval'}
NOTES = ('valid-hit', 'test-hit', 'valid-note', 'test-note')
SETS = {'tune': 1704, 'eval': 1402, 'transfer': 1193, 'valid-hit': 512, 'test-hit': 502,
        'valid-note': 384, 'test-note': 382, 'valid-solo': 252, 'test-solo': 312,
        'valid-drums': 90, 'drum-hit': 250, 'bass-hit': 262, 'music-clips': 90}
FSD_CSV = {'dev': 'ce4ab5f01baa5a52b0ec892edaf137a7560743fce3a70155f8bf975c197ded1b',
           'eval': 'ef861a4619691783bfceb7f43e1a395dcf969150ba4ad34dcb36b93abd26b3d6'}
# docs/evaluations/{sfx-tags-2026-11-06,ui-sounds-2026-11-10}. An explicit
# Ringtone is a narrower test than the older Telephone proxy. Singing classes
# come from FSD50K itself. Never use speech or an artist name to infer vocals.
FSD_REFERENCE = {
    'gunshot': ('Gunshot_and_gunfire', None), 'footsteps': ('Walk_and_footsteps', 'Run'),
    'clock': ('Clock', 'Tick'), 'chimes': ('Chime', None), 'cat meow': ('Meow', 'Cat'),
    'applause': ('Applause', 'Clapping'), 'knock': ('Knock', None), 'typing': ('Typing', None),
    'train': ('Train', 'Rail_transport'), 'door': ('Door', None), 'phone ring': ('Ringtone', 'Telephone'),
    'male vocal': ('Male_singing', 'Singing'), 'female vocal': ('Female_singing', 'Singing'),
}
AMBIENCE = ('wind ambience', 'bird ambience', 'machine ambience', 'water ambience',
            'rain ambience', 'crowd ambience')
SOURCES = {
    'fsd': 'FSD50K official classes. Historical evaluation exposure. The phone ring head trained on eval.',
    'notes': 'NSynth full four-second notes. Quality bits come from the source. No inferred effects.',
    'hits': 'NSynth cropped notes. No quality scores on crops. Synth hit uses the short-clip proxy.',
    'valid-solo': 'TinySOL fold 2. Isolated note crops. Validation only.',
    'test-solo': 'URMP isolated note crops. Local research only. Several notes per track.',
    'valid-drums': 'CC0 hardware and handclap banks. Validation only. Correlated presets.',
    'drum-hit': 'yojul drum pack. Weak reference for the main hit. One group. Ambiguous clap/snare omitted.',
    'bass-hit': 'IDMT bass. Local noncommercial evaluation only. CC BY-NC-ND. Four instruments.',
    'music-clips': 'MUSDB18 research only. Two labels from stem energy and removal. Three mixes per song.',
}


def load(path):
    return json.loads(path.read_text(), object_pairs_hook=unique_fields)


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def picker_keys(catalog):
    keys = {r['key'] for r in catalog['labels']}
    mapped = {r['label']: r['pickerKey'] for r in catalog['raw']}
    require(len(keys) == len(catalog['labels']) == 172 and len(mapped) == len(catalog['raw']) == 216
            and set(mapped.values()) == keys, 'Missing, ambiguous or unexpected catalog identity')
    for r in catalog['labels']:
        require(mapped[r['label']] == r['key'] == r['dimension'] + ':' + r['label'], 'Invalid picker alias')
    return mapped


def canonical(labels, keys):
    """For equivalent raw names one positive wins. Never fill a missing label with zero."""
    result = {}
    for name, value in labels.items():
        require(name.startswith('cat:') and name[4:] in keys, 'Unknown reference ' + name)
        require(value in (0, 1, 'present', 'absent'), 'Missing or malformed reference')
        key = keys[name[4:]]
        result[key] = max(result.get(key, 0), int(value in (1, 'present')))
    return result


def fsd_extra(classes, present):
    # Keep the primary 44 decisions unchanged. Additional supervision for
    # foley/percussion/water in fsd50k_extra does not redefine the first test.
    extra = labels_for(classes)
    result = {k: int(v) for k, v in extra.items() if k in ('cat:thunder', 'cat:explosion', 'cat:shaker')}
    for name, (positive, ambiguous) in FSD_REFERENCE.items():
        if positive in classes or ambiguous not in classes:
            result['cat:' + name] = int(positive in classes)
    result['cat:ambience'] = int(any(name in present for name in AMBIENCE))
    return result


def fsd_classes(work, part):
    path = work / 'meta' / (part + '.csv')
    require(hashlib.sha256(path.read_bytes()).hexdigest() == FSD_CSV[part], 'Different FSD50K metadata')
    with path.open(newline='') as f:
        return {r['fname']: set(r['labels'].split(',')) for r in csv.DictReader(f)
                if r.get('split', 'val') == 'val'}


def fsd_labels(item, part, classes, keys):
    prefix, _, number = item['id'].partition(':')
    require(prefix == 'fsd50k-' + part and number in classes, 'Wrong FSD50K split')
    values = classes[number]
    present = set(label_tags(values))
    expected = {'cat:' + t: 'present' if t in present else 'absent' for tags in FSD50K.values() for t in tags}
    require(expected == item['labels'] and {keys[k[4:]].split(':')[1] for k in expected} == set(LABELS),
            'Different primary FSD50K references')
    return canonical({**expected, **fsd_extra(values, present)}, keys)


def note_labels(item, dataset, meta):
    prefix = 'nsynth:' + dataset + '-'
    key = item['id'].removeprefix(prefix)
    require(item['id'].startswith(prefix) and key in meta, 'Wrong NSynth split, crop or note')
    row = meta[key]
    family, source = row['instrument_family_str'], row['instrument_source_str']
    require(row['note_str'] == key and row['instrument_str'] == item['artist'], 'Different NSynth instrument')
    present = set(nsynth_labels(family, source))
    labels = item['labels'].copy()
    require(all((k[4:] in present) == bool(v) for k, v in labels.items()), 'Inconsistent NSynth metadata')
    labels['cat:electric piano'] = int('electric piano' in present)
    # scripts/build-short-clip-bench.py nsynth_truth. Never guess a specific
    # reed or string instrument from its family. Horn appears as brass.
    if source == 'acoustic':
        labels['cat:horn'] = int(family == 'brass')
    if dataset.endswith('-hit'):
        if source == 'synthetic' and family in ('synth_lead', 'keyboard', 'bass'):
            labels['cat:synth hit'] = 1
        elif source == 'acoustic':
            labels['cat:synth hit'] = 0
    else:
        # scripts/audio-model/prepare-nsynth.py labels_for. Preserve bits
        # only for intact notes. Do not convert weak effect absences to truth.
        qualities = row['qualities_str']
        require(isinstance(qualities, list) and len(qualities) == sum(row['qualities']), 'Inconsistent qualities')
        for value, label in NSYNTH_QUALITIES.items():
            labels['cat:' + label] = int(value in qualities)
    return labels


def notes(work, split):
    path = work / 'meta' / (split + '-notes.json')
    if path.is_file():
        return load(path)
    with tarfile.open(work / ('nsynth-' + split + '.tar.gz'), mode='r|gz') as tar:
        for entry in tar:
            if entry.name == f'nsynth-{split}/examples.json' and entry.isfile():
                return json.load(tar.extractfile(entry), object_pairs_hook=unique_fields)
    raise ValueError('Missing NSynth metadata')


def overlap(a, b, training=None):
    """Check every official metadata row, including instruments with no selected probe."""
    def shared(*fields):
        def values(rows):
            return {tuple(v[k] for k in fields) for v in rows.values()}
        return len(values(a) & values(b))

    require(not (a.keys() & b.keys()) and not shared('note') and not shared('note_str'),
            'NSynth valid and test share a note')
    report = dict(validNotes=len(a), testNotes=len(b), sharedNotes=0,
                  sharedInstruments=shared('instrument_str'), sharedInstrumentIds=shared('instrument'),
                  sharedInstrumentPitchPairs=shared('instrument_str', 'pitch'),
                  note='NSynth valid and test have distinct notes but share instruments. Crops and full notes overlap.')
    if training is not None:
        selected = {r['instrument'] for r in training}
        reserved = {v['instrument_str'] for rows in (a, b) for v in rows.values()}
        require(selected.isdisjoint(reserved), 'Training instrument present in NSynth valid or test')
        report.update(selectedTrainingNotes=len(training), selectedTrainingInstruments=len(selected),
                      sharedWithSelectedTraining=0)
    return report


def source_for(dataset):
    if dataset in FSD:
        return 'fsd'
    if dataset in NOTES:
        return 'hits' if dataset.endswith('-hit') else 'notes'
    return dataset


def prepare(work, keys):
    classes = {k: fsd_classes(work, k) for k in ('dev', 'eval')}
    metadata = {k: notes(work, k) for k in ('valid', 'test')}
    training = work / 'train-notes/items.json'
    shared = overlap(metadata['valid'], metadata['test'], load(training)['items'] if training.is_file() else None)
    out = []
    for dataset, size in SETS.items():
        folder = work / dataset
        items = load(folder / (dataset + '.json'))['items']
        require(len({i['id'] for i in items}) == len(items) == size, 'Missing or repeated clips in ' + dataset)
        durations = load(folder / 'durations.json') if dataset in FSD else {}
        source = source_for(dataset)
        split = 'dev' if dataset == 'tune' or dataset.startswith('valid-') else 'test'
        for i in items:
            require(isinstance(i['artist'], str) and i['artist'].strip(), 'Missing source group')
            if dataset in FSD:
                labels = fsd_labels(i, FSD[dataset], classes[FSD[dataset]], keys)
            elif dataset in NOTES:
                labels = canonical(note_labels(i, dataset, metadata[dataset.split('-')[0]]), keys)
            else:
                labels = canonical(i['labels'], keys)
            require(labels, 'No judged labels')
            row = dict(dataset=dataset, id=i['id'], artist=i['artist'], labels=labels,
                       split=split, source=source, localOnly=dataset in ('test-solo', 'bass-hit'))
            if dataset in FSD:
                seconds = durations[i['id']]
                require(math.isfinite(seconds) and seconds > 0, 'Missing or invalid duration')
                row.update(seconds=seconds, localOnly=seconds > 30)
            out.append(row)
    return out, shared


def coverage(items):
    positives = Counter(k for row in items for k, v in row['labels'].items() if v)
    known = Counter(k for row in items for k in row['labels'])
    return dict(clips=len(items), groups=len({i['artist'] for i in items}), localOnly=sum(i['localOnly'] for i in items),
                supported=len(positives), knownPairs=sum(known.values()),
                byLabel={k: dict(positive=positives[k], negative=known[k] - positives[k]) for k in sorted(known)})


def build(work):
    keys = picker_keys(load(work / 'catalog.json'))
    items, shared = prepare(work, keys)
    raw = json.dumps(items, sort_keys=True, separators=(',', ':')) + '\n'
    report = {'referencesSha256': digest(items), 'pickerKeysSha256': digest(keys),
              'itemsFileSha256': hashlib.sha256(raw.encode()).hexdigest(),
              'sources': SOURCES, 'nsynth': shared,
              'datasets': {s: coverage([i for i in items if i['dataset'] == s]) for s in SETS}}
    for split in ('dev', 'test'):
        rows = [i for i in items if i['split'] == split]
        report[split] = sorted({k for row in rows for k, v in row['labels'].items() if v})
        report[split + 'Eligible'] = sorted({k for row in rows if not row['localOnly'] for k, v in row['labels'].items() if v})
    output = work / 'catalog-references'
    output.mkdir(exist_ok=True)
    (output / 'items.json').write_bytes(raw.encode())
    (output / 'coverage.json').write_text(json.dumps(report, indent=2) + '\n')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    data = build(parser.parse_args().work)
    print(data['referencesSha256'])
    print({key: len(data[key]) for key in ('dev', 'test', 'devEligible', 'testEligible')})
