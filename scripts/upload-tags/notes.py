"""Build duration probes from the official NSynth valid or test tarball.

These are controlled transformations, not new human labels for real uploads.
No recordings or per-note predictions go into the repository. Keep the archive
and local output together. The test split must never be used to tune cutoffs.
"""
import argparse
import hashlib
import io
import json
import sys
import tarfile
import wave
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'audio-model'))
from labelmap import nsynth_labels  # noqa: E402

RATE = 16000
TAGS = ['synthesizer', 'synth bass', 'bass guitar', 'guitar', 'flute', 'strings',
        'voice', 'mallet instrument', 'piano', 'organ']
NEGATIVES = ['bird ambience', 'wind ambience', 'rain ambience', 'crowd ambience',
             'foley', 'spoken phrase', 'snare', 'kick', 'drums', 'percussion']
COUNTS = {'hit': 32, 'note': 24, 'tail': 12, 'loop': 12}


def rank(name):
    return hashlib.sha256(('dge-duration-v1:' + name).encode()).hexdigest()


def labels(item):
    return set(nsynth_labels(item['instrument_family_str'], item['instrument_source_str']))


def annotations(present, lead):
    # A struck mallet note is not a clean negative for percussion. For tail probes,
    # score the final event only: omit the lead instrument rather than count it as
    # another detection or a false alarm. Other target labels stay unchanged.
    omit = set(lead)
    if 'mallet instrument' in present:
        omit.add('percussion')
    return {'cat:' + t: int(t in present) for t in TAGS + NEGATIVES if t not in omit}


def samples(data, seconds):
    # Fade only cut boundaries. NSynth notes have a one-second release.
    out = data[:round(RATE * seconds)].astype(float)
    fade = min(len(out), 160)
    out[-fade:] *= np.linspace(1, 0, fade)
    return out.astype('<i2')


def build(archive, work, split):
    groups = defaultdict(list)
    instruments = defaultdict(list)
    with tarfile.open(archive) as tar:
        meta = json.load(tar.extractfile('nsynth-' + split + '/examples.json'))
    for key, row in meta.items():
        groups[row['instrument_str'][:-4]].append(key)
        instruments[row['instrument_str']].append(key)
    for ids in [*groups.values(), *instruments.values()]:
        ids.sort(key=rank)
    probes = defaultdict(list)
    for group, ids in sorted(groups.items()):
        for kind, count in COUNTS.items():
            for i, key in enumerate(sorted(ids, key=lambda k: rank(kind + k))[:count]):
                seq = [key]
                if kind == 'loop':
                    # A five-second phrase played seven times on one instrument.
                    pool = instruments[meta[key]['instrument_str']]
                    seq += [pool[(pool.index(key) + j) % len(pool)] for j in range(1, 5)]
                elif kind == 'tail':
                    # The only note in the last four seconds. Alternate 15 and 25 seconds.
                    # The first instrument deliberately differs from the last.
                    pool = groups['organ_electronic' if group != 'organ_electronic' else 'guitar_acoustic']
                    seq += [pool[(i * 5 + j) % len(pool)] for j in range(5)]
                probes[kind].append((key, seq, i))
    wanted = {k for entries in probes.values() for _, seq, _ in entries for k in seq}
    audio = {}
    with tarfile.open(archive, 'r|gz') as tar:
        for f in tar:
            key = Path(f.name).stem
            if f.name.endswith('.wav') and key in wanted:
                with wave.open(io.BytesIO(tar.extractfile(f).read())) as wav:
                    assert wav.getparams()[:3] == (1, 2, RATE)
                    audio[key] = np.frombuffer(wav.readframes(4 * RATE), dtype='<i2')
    assert audio.keys() == wanted
    folder = work / 'audio'
    folder.mkdir(exist_ok=True, parents=True)
    for kind, entries in probes.items():
        name = split + '-' + kind
        (work / name).mkdir(exist_ok=True)
        items = []
        for key, seq, i in entries:
            if kind == 'loop':
                pcm = np.tile(np.concatenate([samples(audio[k], 1) for k in seq]), 7)
            elif kind == 'tail':
                lead = np.concatenate([samples(audio[k], 2) for k in seq[1:]])
                pcm = np.concatenate([np.tile(lead, 1 + i % 2), np.zeros(RATE, dtype='<i2'), audio[key]])
            elif kind == 'hit':
                pcm = samples(audio[key], [0.75, 1.5, 2.25][i % 3])
            else:
                pcm = audio[key]
            uid = name + '-' + key
            with wave.open(str(folder / (uid + '.wav')), 'wb') as out:
                out.setparams((1, 2, RATE, len(pcm), 'NONE', 'not compressed'))
                out.writeframes(pcm.tobytes())
            present = set().union(*(labels(meta[k]) for k in seq))
            lead = labels(meta[seq[1]]) if kind == 'tail' else set()
            items.append({'id': 'nsynth:' + uid, 'artist': meta[key]['instrument_str'],
                          'labels': annotations(present, lead)})
        (work / name / (name + '.json')).write_text(json.dumps({'items': items, 'tags': TAGS + NEGATIVES}))
        print(name, len(items), 'clips', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('split', choices=['valid', 'test'])
    args = parser.parse_args()
    build(args.work / ('nsynth-' + args.split + '.tar.gz'), args.work, args.split)
