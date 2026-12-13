"""Offline experiment with local corrections. No actual listener data is used.

On FSD50K validation only, simulate the user correcting each missed or
incorrect tag. Check the app's reviewed-example gates on OTHER uploaders.
Use <=10 s only, so one CLAP fingerprint describes the whole recording.
The input labels are curated proxies and the number of simulated corrections
is optimistic. This does not change a tag or save a profile in the app.
"""
import argparse
import json
from pathlib import Path

import numpy as np

from screen import load
from train import counts, unit


def replay(records, shown):
    clips = [r for r in records if r['duration'] <= 10 and r['clap'][0]['embedding']]
    x = unit([r['clap'][0]['embedding'] for r in clips], require_nonzero=True)
    scores = x @ x.T
    groups = np.array([r['group'] for r in clips])
    # Ignore every correction from the target's uploader, including itself.
    scores[groups[:, None] == groups[None, :]] = -1
    changes = {}
    tags = sorted(set.intersection(*(set(r['labels']) for r in clips)))
    for tag in tags:
        y = np.array([r['labels'][tag] == 1 for r in clips])
        # cymbal in the measured set also matches the tagger's source:cymbals.
        ids = {tag, 'source:cymbals'} if tag == 'effect:cymbal' else {tag}
        before = np.array([not ids.isdisjoint(shown[r['id']]) for r in clips])
        positive = np.max(scores[:, y & ~before], axis=1, initial=-1)
        negative = np.max(scores[:, ~y & before], axis=1, initial=-1)
        # Simulate learnedDjScores reviewed-example cutoffs. Conflicting votes abstain.
        add = (positive >= .88) & (positive - negative >= .04)
        remove = (negative >= .94) & (negative - positive >= .04)
        after = (before | add) & ~remove
        if (before != after).any():
            changes[tag] = {'before': counts(y, before), 'after': counts(y, after)}
    return {'clips': len(clips), 'uploaders': len(set(groups)), 'tags': len(tags), 'changes': changes}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    args = parser.parse_args()
    data = load(args.work, 'tune')
    decisions = json.loads((args.work / 'tune/before-labels.json').read_text())
    if decisions.keys() != {r['id'] for r in data}:
        raise ValueError('Expected complete baseline decisions on the validation set')
    result = replay(data, decisions)
    (args.work / 'tune/feedback.json').write_text(json.dumps(result, indent=2) + '\n')
    print(result['clips'], 'validation clips;', len(result['changes']), 'tags with changed predictions')
