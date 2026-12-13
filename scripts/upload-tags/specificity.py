"""Count instrument false alarms on one-shots outside the relevant NSynth family.

Keep this diagnostic separate from scored NSynth tags. For example, the data
can identify reeds but does not say whether any reed is actually a bassoon.
The family exclusion protects plausible positives from becoming negatives.
"""
import argparse
import json
from pathlib import Path


EXCLUDED = {
    'source:bassoon': {'reed'},
    'source:clarinet': {'reed'},
    'source:saxophone': {'reed'},
    'source:cello': {'string'},
    'source:violin / fiddle': {'string'},
    'source:horn': {'brass'},
    'source:harp': {'string'},
    'effect:vocal laugh': {'vocal'},
    'source:breath': {'vocal'},
    'effect:whoosh': set(),
    'source:bell': {'mallet'},
    'effect:clap': {'mallet'},
}


def count(items, decisions):
    if decisions.keys() != {i['id'] for i in items} or len(decisions) != len(items):
        raise ValueError('Require every clip exactly once')
    results = {}
    for key, excluded in EXCLUDED.items():
        keys = {key}
        if key == 'source:violin / fiddle':
            keys.add('source:violin')
        negatives = [i['id'] for i in items if i['artist'].split('_')[0] not in excluded]
        if not negatives:
            continue
        fp = sum(not keys.isdisjoint(decisions[clip]) for clip in negatives)
        results[key] = dict(fp=fp, negatives=len(negatives), falseAlarmRate=fp / len(negatives))
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('name', choices=['valid-hit', 'test-hit'])
    parser.add_argument('run')
    args = parser.parse_args()
    root = args.work / args.name
    items = json.loads((root / (args.name + '.json')).read_text())['items']
    all_tags = json.loads((root / (args.run + '-labels.json')).read_text())
    results = count(items, all_tags)
    (root / (args.run + '-specificity.json')).write_text(json.dumps(results, indent=2) + '\n')
    for key, r in results.items():
        print(key, r['fp'], '/', r['negatives'])
