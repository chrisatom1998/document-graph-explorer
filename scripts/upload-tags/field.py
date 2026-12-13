"""Create end-only and repeated-field-recording checks from the FSD splits.

Do not pool these probes with the original uploads. Each annotation describes
the entire sound event (2.25 to 10 s) and a cropped background that has none
of the monitored labels. Retain uploader split isolation. No audio is shipped.
"""
import argparse
import hashlib
import json
import wave
from pathlib import Path

import numpy as np

RATE = 44100
TAGS = ['wind ambience', 'rain ambience', 'machine ambience', 'foley', 'environmental sound',
        'bird ambience', 'vocal scream', 'gong', 'tambourine', 'vocal shout', 'crowd ambience']
INSTRUMENTS = ['bass guitar', 'strings', 'voice', 'piano', 'organ', 'mallet instrument', 'harp']


def rank(item):
    return hashlib.sha256(('dge-field-v1:' + item['id']).encode()).digest()


def path(work, item):
    return work / 'audio' / (item['id'].split(':')[-1] + '.wav')


def samples(work, item):
    with wave.open(str(path(work, item))) as wav:
        return np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2')


def select(work, split, tags, minimum=2.25):
    data = json.loads((work / split / (split + '.json')).read_text())
    backgrounds, events = [], []
    for item in sorted(data['items'], key=rank):
        with wave.open(str(path(work, item))) as wav:
            if wav.getparams()[:3] != (1, 2, RATE):
                raise ValueError('Expected the original FSD50K 44.1 kHz mono WAV files')
            length = wav.getnframes() / RATE
        item['labels'] = {'cat:' + tag: item['labels']['cat:' + tag] for tag in tags}
        if minimum < length < 10:
            events.append(item)
        if length >= 20 and 'present' not in item['labels'].values():
            backgrounds.append(item)
    # Include all the listed target families, plus unrelated short samples.
    selected = {}
    for tag in tags:
        options = [i for i in events if i['labels']['cat:' + tag] == 'present']
        selected.update({i['id']: i for i in options[:16]})
    others = [i for i in events if 'present' not in i['labels'].values()]
    selected.update({i['id']: i for i in others[:64]})
    if not backgrounds:
        raise ValueError('Need backgrounds with no monitored label')
    return list(selected.values()), backgrounds


def faded(x):
    signal = x.astype(float)
    ramp = np.linspace(0, 1, round(.005 * RATE))
    signal[:len(ramp)] *= ramp
    signal[-len(ramp):] *= ramp[::-1]
    return signal.astype('<i2')


def build(work, split, instruments=False):
    tags = INSTRUMENTS if instruments else TAGS
    items, backgrounds = select(work, split, tags, .6 if instruments else 2.25)
    probes = {'insert': []} if instruments else {'end': [], 'repeat': []}
    for i, item in enumerate(items):
        event = faded(samples(work, item))
        length = RATE * (20 if i % 2 else 10)
        background = backgrounds[i % len(backgrounds)]
        lead = faded(samples(work, background)[:length])
        for kind in probes:
            pcm = np.resize(event, [35, 45, 60][i % 3] * RATE) if kind == 'repeat' else np.concatenate([lead, event])
            uid = 'field-' + kind + '-' + item['id'].split(':')[-1]
            row = dict(item, id='control:' + uid)
            if kind != 'repeat':
                row['background'] = background['id']
            probes[kind].append(row)
            with wave.open(str(path(work, row)), 'wb') as out:
                out.setparams((1, 2, RATE, len(pcm), 'NONE', 'not compressed'))
                out.writeframes(pcm.tobytes())
    for kind, rows in probes.items():
        name = ('valid' if split == 'tune' else 'test') + '-' + kind
        target = work / name
        target.mkdir(exist_ok=True)
        (target / (name + '.json')).write_text(json.dumps({'tags': tags, 'items': rows}))
        print(name, len(rows), 'probes,', len(backgrounds), 'eligible backgrounds', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--instruments', action='store_true',
                        help='build separate musical endings from original 0.6–10 second recordings')
    args = parser.parse_args()
    for split in ['tune', 'eval']:
        build(args.work, split, args.instruments)
