"""Sensitivity check for specific hits in FSD50K drum kits.

The standard benchmark treats a missing mapped class as a negative. A kit
can contain a real kick, snare, hat or cymbal without those specific labels.
Keep every positive. Separately count unlabelled predictions on kits, then
calculate the same scores with those ambiguous negatives excluded.
"""
import argparse
import csv
import json
from pathlib import Path

from compare import metrics

HITS = ['kick', 'snare', 'hi-hat', 'cymbal', 'crash cymbal']


def score(rows, predictions, report):
    if not report['complete'] or set(predictions) != set(rows) or len(rows) != report['clips']:
        raise ValueError('Need decisions for every clip')
    result = {}
    for tag in HITS:
        key = 'effect:' + tag
        counts = dict(tp=0, fp=0, fn=0, positives=0, negatives=0)
        kits = predicted = 0
        for clip, row in rows.items():
            shown = key in predictions[clip] or (tag == 'cymbal' and 'source:cymbals' in predictions[clip])
            if tag in row['tags_present'].split(';'):
                counts['positives'] += 1
                counts['tp' if shown else 'fn'] += 1
            else:
                counts['negatives'] += 1
                counts['fp'] += int(shown)
                if 'Drum_kit' in row['fsd50k_classes'].split(';'):
                    kits += 1
                    predicted += int(shown)
        if any(report['current'][key]['all'][k] != v for k, v in counts.items()):
            raise ValueError('Replay differs from benchmark for ' + tag)
        counts['fp'] -= predicted
        counts['negatives'] -= kits
        result[tag] = {'unlabelledKits': kits, 'predictionsOnUnlabelledKits': predicted,
                       'otherCases': metrics([counts])}
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ['manifest', 'decisions', 'report', 'output']:
        parser.add_argument(key, type=Path)
    args = parser.parse_args()
    with args.manifest.open() as f:
        annotations = {r['id']: r for r in csv.DictReader(f)}
    summary = score(annotations, json.loads(args.decisions.read_text()), json.loads(args.report.read_text()))
    args.output.write_text(json.dumps(summary, indent=2) + '\n')
