"""Prepare a small, reproducible NSynth train sample for the one-shot experiment.

python3 scripts/upload-tags/note_training_data.py WORK
THREADS=2 node scripts/embed-clap.mjs WORK/train-notes/manifest.json WORK/train-notes/embeddings.jsonl

NSynth by Google Inc., CC BY 4.0, https://magenta.tensorflow.org/datasets/nsynth
Engel et al., Neural Audio Synthesis of Musical Notes with WaveNet Autoencoders
(2017), https://arxiv.org/abs/1704.01279. Each clip retains the attack and
has a 10 ms fade at the cut. Keep audio, attribution and metadata together.
"""
import argparse
import hashlib
import io
import json
import subprocess
import sys
import tarfile
import wave
from collections import Counter, defaultdict
from functools import cache
from pathlib import Path

import numpy as np

from prepare import encoder

# notes.py adds audio-model to sys.path. Don't let that shadow the local train.py.
_original_path = sys.path[:]
try:
    from notes import NEGATIVES, RATE, TAGS, annotations, nsynth_labels, samples
finally:
    sys.path[:] = _original_path

SOURCE = ('https://storage.googleapis.com/download.magenta.tensorflow.org/datasets/nsynth/'
          'nsynth-train.jsonwav.tar.gz?generation=1491691366751000')
LICENSE = 'https://creativecommons.org/licenses/by/4.0/'
SEED = 'upload-nsynth-train-v1'
PREFIX_BYTES = 768 * 1024**2
REVISION = '7733ecc39e6cdcc702474e0326a8e9b91c96f34a6567e0d106106204a808431f'
NOTE_LIMIT = 9000
DURATIONS = (0.75, 1.5, 2.25)


@cache
def excluded_instruments():
    base = Path(__file__).resolve().parents[2] / 'docs/evaluations'
    short = json.loads((base / 'short-clips-2026-10-04/reserved-test-families.json').read_text())
    synth = json.loads((base / 'synth-clips-2026-10-05/reserved-test-families.json').read_text())
    return set(short['nsynthInstruments']) | {s.removeprefix('nsynth:') for s in synth['nsynthTestInstruments']}


def reserved(instrument):
    # Match audio-model/prepare-nsynth.py including unlisted synth-fresh instruments.
    digest = hashlib.sha256(('synth-fresh-inst|' + instrument).encode()).hexdigest()
    return instrument in excluded_instruments() or int(digest[:8], 16) % 4 == 0


def prefix(folder):
    """Fetch bounded ranges only. Authenticate the entire prefix before decoding."""
    path = folder / 'prefix.gz'
    part = path if path.exists() else path.with_suffix('.part')
    if part != path:
        chunk = 32 * 1024**2
        with part.open('wb') as out:
            for start in range(0, PREFIX_BYTES, chunk):
                data = subprocess.check_output(['curl', '-fsSL', '--retry', '3', '--max-time', '180',
                                                '--max-filesize', str(chunk), '--range',
                                                f'{start}-{start + chunk - 1}', SOURCE])
                if len(data) != chunk:
                    raise ValueError('Incomplete NSynth train byte range')
                out.write(data)
    with part.open('rb') as f:
        if part.stat().st_size != PREFIX_BYTES or hashlib.file_digest(f, 'sha256').hexdigest() != REVISION:
            raise ValueError(f'Unexpected NSynth train prefix. Remove {part} and retry.')
    if part != path:
        part.replace(path)
    return path


def candidates(path):
    # The train archive has shuffled WAV members before its examples.json.
    # NSynth names encode <family>_<source>_<number>-<pitch>-<velocity>.
    seen = set()
    count = 0
    with tarfile.open(path, mode='r|gz', bufsize=65536) as tar:
        for member in tar:
            if not member.isfile() or not member.name.endswith('.wav'):
                continue
            if Path(member.name).parent != Path('nsynth-train/audio'):
                raise ValueError('Unexpected NSynth split')
            count += 1
            name = Path(member.name).stem
            instrument, pitch, velocity = name.rsplit('-', 2)
            family, source, _ = instrument.rsplit('_', 2)
            if not reserved(instrument):
                data = tar.extractfile(member).read()
                with wave.open(io.BytesIO(data)) as wav:
                    if wav.getparams()[:4] != (1, 2, RATE, 4 * RATE):
                        raise ValueError('Unexpected WAV format for ' + name)
                    pcm = wav.readframes(round(max(DURATIONS) * RATE))
                attack = pcm[:2 * round(min(DURATIONS) * RATE)]
                digest = hashlib.sha256(attack).digest()
                # Avoid duplicate attacks and near-silence even at the shortest cut.
                if digest not in seen and np.mean(np.frombuffer(attack, '<i2').astype(float) ** 2) > 25:
                    seen.add(digest)
                    yield dict(name=name, instrument=instrument, pitch=int(pitch), velocity=int(velocity),
                               family=family, source=source, sourceSha256=hashlib.sha256(data).hexdigest()), pcm
            # Stop on a complete record, well before the deliberate gzip truncation.
            if count == NOTE_LIMIT:
                return
    raise ValueError('Too few train notes in prefix')


def select(rows):
    """Round-robin instruments. Keep each instrument/pitch pair at most once."""
    pools = defaultdict(list)
    for item, pcm in rows:
        tags = nsynth_labels(item['family'], item['source'])
        # Synth bass, synthetic guitars etc. also supply synthesizer positives.
        group = next((t for t in TAGS if t != 'synthesizer' and t in tags),
                     'synthesizer' if 'synthesizer' in tags else item['family'])
        item['labels'] = annotations(set(tags), set())
        rank = hashlib.sha256((SEED + '/' + item['name']).encode()).digest()
        pools[group].append((rank, item, pcm))
    for group, limit in [(t, 120) for t in TAGS] + [(f, 90) for f in ('brass', 'reed', 'keyboard')]:
        counts = Counter()
        pitches = set()
        ordered = []
        for rank, item, pcm in sorted(pools[group]):
            instrument = item['instrument']
            key = instrument, item['pitch']
            if key in pitches:
                continue
            pitches.add(key)
            ordered.append((counts[instrument], rank, item, pcm))
            counts[instrument] += 1
        if len(ordered) < limit:
            raise ValueError('Insufficient train notes for ' + group)
        for i, (_, _, item, pcm) in enumerate(sorted(ordered)[:limit]):
            seconds = DURATIONS[i % len(DURATIONS)]
            yield {**item, 'id': 'nsynth:train-hit-' + item['name'], 'artist': item['instrument'],
                   'seconds': seconds, 'license': LICENSE}, samples(np.frombuffer(pcm, '<i2'), seconds)


def build(work):
    folder = work / 'train-notes'
    audio = folder / 'audio'
    audio.mkdir(exist_ok=True, parents=True)
    # embed-clap.mjs resumes by ID alone. Refuse to reuse a different encoder
    # or a previous crop under the same ID, including in sharded feature files.
    model = encoder()
    previous = None
    if any(folder.glob('*.jsonl')):
        old = json.loads((folder / 'items.json').read_text())
        if old.get('encoder') != model or old.get('revision') != REVISION or old.get('seed') != SEED:
            raise ValueError('Use a fresh work directory for a changed encoder or dataset')
        previous = {item['id']: item['sha256'] for item in old['items']}
    clips, items = [], []
    for item, samples_i16 in select(candidates(prefix(folder))):
        path = audio / ('train-hit-' + item['name'] + '.wav')
        data = io.BytesIO()
        with wave.open(data, 'wb') as wav:
            wav.setparams((1, 2, RATE, len(samples_i16), 'NONE', 'not compressed'))
            wav.writeframes(samples_i16.tobytes())
        item['sha256'] = hashlib.sha256(data.getvalue()).hexdigest()
        if previous is not None and previous.get(item['id']) != item['sha256']:
            raise ValueError('Use a fresh work directory for changed crops')
        path.write_bytes(data.getvalue())
        items.append(item)
        clips.append({'id': item['id'], 'path': str(path.resolve())})
    counts = Counter(item['instrument'] for item in items)
    metadata = dict(items=items, tags=TAGS + NEGATIVES, source=SOURCE, revision=REVISION,
                    prefixBytes=PREFIX_BYTES, notesScanned=NOTE_LIMIT, split='train', seed=SEED,
                    encoder=model, license=LICENSE, instrumentCounts=counts,
                    attribution='NSynth, Google Inc. (2017), https://magenta.tensorflow.org/datasets/nsynth',
                    transform='First 0.75, 1.5 or 2.25 s with a 10 ms fade-out')
    (folder / 'items.json').write_text(json.dumps(metadata))
    (folder / 'manifest.json').write_text(json.dumps({'clips': clips}))
    print(len(items), 'train notes from', len(counts), 'instruments')
    print({t: sum(i['labels']['cat:' + t] for i in items) for t in TAGS})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('work', type=Path, help='local directory containing train-notes/ outside the checkout')
    build(parser.parse_args().work)
