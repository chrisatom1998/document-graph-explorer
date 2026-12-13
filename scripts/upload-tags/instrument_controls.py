"""Check false alarms for pitched instruments outside the 44-label FSD score.

FSD50K has no synthesizer annotation. These are proxy negatives selected by
the same conservative exclusion rules as for the short classifiers. Absence
of a label here is weaker evidence than a separate, annotated instrument.
"""
import argparse
import csv
import json
from pathlib import Path

from compare import PARTS
from compare_astra import duration, read_decisions
from short_instruments import safe_negative
from train import cpu_rows

WATCH = ('source:synthesizer', 'effect:synth bass', 'source:flute', 'source:saxophone',
         'source:cello', 'source:clarinet', 'source:bassoon', 'source:horn')


def counts(classes, seconds, decisions):
    if classes.keys() != seconds.keys() or classes.keys() != decisions.keys():
        raise ValueError('Require one set of labels and decisions per recording')
    for tag in WATCH:
        eligible = [i for i, labels in classes.items() if safe_negative(labels, tag.split(':')[1])]
        for part in PARTS:
            ids = [i for i in eligible if part == 'all' or duration(seconds[i]) == part]
            if ids:
                alarms = sum(tag in decisions[i] for i in ids)
                yield dict(tag=tag, part=part, negatives=len(ids), alarms=alarms, rate=alarms / len(ids))


def check(work, dataset, runs):
    folder = work / dataset
    with (folder / 'manifest.csv').open() as f:
        manifest = list(csv.DictReader(f))
    classes = {row['id']: set(row['fsd50k_classes'].split(';')) - {''} for row in manifest}
    if len(classes) != len(manifest) or not classes:
        raise ValueError('Missing or duplicated clip in manifest')
    seconds = {key: row['duration'] for key, row in cpu_rows(work, dataset).items()}
    for run in runs:
        path = folder / run
        data = json.loads(path.with_suffix('.json').read_text())
        if not data['complete'] or data['clips'] != len(classes) or data['mode'] != 'full' or data['withNames'] or data['reliableOnly']:
            raise ValueError('Use complete full, audio-only replays')
        decisions = read_decisions((folder / (run + '-labels.json')).read_text())
        for result in counts(classes, seconds, decisions):
            yield dict(dataset=dataset, run=run, **result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--dataset', choices=['tune', 'eval'], required=True)
    parser.add_argument('--runs', nargs='+', required=True)
    args = parser.parse_args()
    rows = list(check(args.work, args.dataset, args.runs))
    with args.output.open('w', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=['dataset', 'run', 'tag', 'part', 'negatives', 'alarms', 'rate'],
                                lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
