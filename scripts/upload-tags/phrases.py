"""Prepare a correlated stress test for instruments in 10–25 second clips.

Run after notes.py for the same split. Every clip is an unmodified prefix
of a 35-second NSynth loop. This adds no unique recordings. Report the
phrase and loop results separately and keep test data out of calibration.
"""
import argparse
import hashlib
import io
import json
import re
import wave
from collections import Counter, defaultdict
from pathlib import Path

RATE = 16000
DURATIONS = (10, 15, 20, 25)


def assignments(items, split):
    """Balance durations within each family/source, independent of manifest order."""
    if split not in ('valid', 'test') or not items:
        raise ValueError('Expected a nonempty validation or test loop set')
    pattern = re.compile(rf'nsynth:{split}-loop-(([a-z_]+_(?:acoustic|electronic|synthetic))_[0-9]{{3}})'
                         r'-[0-9]{3}-[0-9]{3}')
    groups = defaultdict(list)
    seen = set()
    for item in items:
        uid = item['id']
        match = pattern.fullmatch(uid)
        if uid in seen or not match or item['artist'] != match[1]:
            raise ValueError(f'Duplicate or mismatched NSynth loop {uid}')
        seen.add(uid)
        groups[match[2]].append(item)

    def rank(item):
        return hashlib.sha256(('dge-phrase-v1:' + item['id']).encode()).digest()

    for group in sorted(groups):
        for i, item in enumerate(sorted(groups[group], key=rank)):
            yield item, DURATIONS[i % len(DURATIONS)]


def prefix(path, seconds):
    with wave.open(str(path), 'rb') as wav:
        if wav.getparams()[:4] != (1, 2, RATE, 35 * RATE) or seconds not in DURATIONS:
            raise ValueError(f'Unexpected loop format or duration for {path}')
        pcm = wav.readframes(35 * RATE)
    # notes.py concatenates five notes played on one instrument, seven times.
    # Check all samples, including the repeats that the prefix will omit.
    phrase = pcm[:5 * RATE * 2]
    if len(phrase) != 5 * RATE * 2 or pcm != phrase * 7:
        raise ValueError(f'Expected seven identical repetitions in {path}')
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as out:
        out.setparams((1, 2, RATE, seconds * RATE, 'NONE', 'not compressed'))
        out.writeframes(pcm[:seconds * RATE * 2])
    return buffer.getvalue()


def save(path, data):
    if path.exists():
        if path.read_bytes() != data:
            raise ValueError(f'Refusing to overwrite a different file at {path}')
    else:
        with path.open('xb') as output:
            output.write(data)


def build(work, split):
    source, name = split + '-loop', split + '-phrase'
    manifest = json.loads((work / source / (source + '.json')).read_text())
    audio = work / 'audio'
    items, counts = [], Counter()
    for item, seconds in assignments(manifest['items'], split):
        old = item['id'].removeprefix('nsynth:')
        new = name + old[len(source):]
        save(audio / (new + '.wav'), prefix(audio / (old + '.wav'), seconds))
        items.append(dict(item, id='nsynth:' + new))
        counts[seconds] += 1
    (work / name).mkdir(exist_ok=True)
    save(work / name / (name + '.json'), json.dumps(dict(manifest, items=items)).encode())
    return counts


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('split', choices=['valid', 'test'])
    args = parser.parse_args()
    print(args.split + '-phrase', dict(build(args.work, args.split)), 'clips by seconds')
