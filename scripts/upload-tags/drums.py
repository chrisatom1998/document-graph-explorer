"""Build a fixed one-shot guard set from yojul/one-shot-hip-hop-drums.

Run `python scripts/upload-tags/drums.py ../bench` with the source at
../bench/drumdata/train.parquet. The pinned download is
https://huggingface.co/datasets/yojul/one-shot-hip-hop-drums/resolve/07be604e729fcf8f7904bca5328d6b09b1ceed7b/data/train-00000-of-00001.parquet
Used Python 3.12, pyarrow 26.0.1, NumPy 2.5.5, soundfile 0.14.0 (libsndfile 1.2.2).
The dataset card declares Apache-2.0. Verify rights to individual samples before
redistributing any audio. Keep both the source and extracted WAVs outside git.

The source has a single split named train. Reserve this sample for evaluation
only. Its single class is a weak label for the main hit. Only compare it to
other drum classes, omitting clap vs snare since these are often layered.
Near-duplicates and other layers may remain. No pack/artist IDs are supplied,
so use one group for the corpus and read only the all-clips results.
"""

import argparse
import hashlib
import io
import json
import wave
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
import soundfile as sf

SOURCE_SHA256 = '78444b6d3045dac18ede1aa9ca86c3b2e7f067eafb7bd4217ccde7caeddcfc64'
SELECTION_SHA256 = 'c9dc5c7b61f8d33dc9b4ddb498fb174182a33c4ed0398c59ab7b00f516598487'
# The source calls class 3 HITHATS. Both HITHATS and OPENHATS mean hi-hat.
# 808S and CYMBALS do not map unambiguously to these four tags.
CLASSES = {1: 'clap', 3: 'hi-hat', 4: 'kick', 5: 'hi-hat', 6: 'snare'}
TAGS = sorted(set(CLASSES.values()))
PER_CLASS = 50
RATE = 16000


def rows(source):
    for batch in pq.ParquetFile(source).iter_batches(256, use_threads=False):
        for row in batch.to_pylist():
            yield row['label'], row['audio']['bytes']


def decode(encoded):
    with sf.SoundFile(io.BytesIO(encoded)) as f:
        if f.samplerate != RATE:
            raise ValueError('Unexpected sample rate')
        if not 0 < f.frames <= 2.25 * RATE:
            return None
        samples = f.read(dtype='float32', always_2d=True).mean(axis=1)
    pcm = np.rint(samples * 32768).clip(-32768, 32767).astype('<i2')
    if not len(pcm) or np.mean((pcm.astype(float) / 32768) ** 2) <= 1e-8:
        return None
    return pcm.tobytes()


def select(source):
    # Rank complete, untrimmed mono hits by their decoded PCM digest. Ignore
    # exact duplicates and exclude conflicting labels across *all* classes.
    unique = {}
    for i, (label, encoded) in enumerate(rows(source)):
        if not encoded:  # The pinned file has three empty blobs.
            continue
        pcm = decode(encoded)
        if pcm is None:
            continue
        key = hashlib.sha256(pcm).hexdigest()
        if unique.setdefault(key, (label, i))[0] != label:
            unique[key] = (None, None)
    selected = {}
    for label in CLASSES:
        hits = sorted((key, i) for key, (cls, i) in unique.items() if cls == label)
        if len(hits) < PER_CLASS:
            raise ValueError(f'Only {len(hits)} unique hits for class {label}')
        for key, i in hits[:PER_CLASS]:
            selected[i] = key
    # A different MP3 decoder can change the PCM digest and hence the sample.
    if hashlib.sha256(''.join(sorted(selected.values())).encode('ascii')).hexdigest() != SELECTION_SHA256:
        raise ValueError('Decoded drum selection changed. Check the decoder versions above.')
    return selected


def build(work):
    source = work / 'drumdata/train.parquet'
    with source.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != SOURCE_SHA256:
            raise ValueError('Unexpected parquet checksum. Use the pinned source.')
    selected = select(source)
    audio = work / 'audio'
    out = work / 'drum-hit'
    audio.mkdir(exist_ok=True)
    out.mkdir(exist_ok=True)
    items = []
    for i, (label, encoded) in enumerate(rows(source)):
        if i not in selected:
            continue
        uid = 'drum-hit-' + selected[i]
        with wave.open(str(audio / (uid + '.wav')), 'wb') as wav:
            wav.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
            wav.writeframes(decode(encoded))
        hit = CLASSES[label]
        labels = {'cat:' + tag: int(tag == hit) for tag in TAGS if {tag, hit} != {'clap', 'snare'}}
        items.append({'id': 'drums:' + uid, 'artist': 'yojul/one-shot-hip-hop-drums', 'labels': labels})
    (out / 'drum-hit.json').write_text(json.dumps({'items': items, 'tags': TAGS}) + '\n')
    print('drum-hit', len(items), 'clips')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    build(parser.parse_args().work)
