"""Build local short-note controls for eval-tag.ts. No fitting or model selection on test-solo.

Run `python scripts/upload-tags/instruments.py ../bench` with Python 3.12,
NumPy, soundfile 0.14 and curl. Keep all audio and per-note results outside Git.

valid-solo: 18 notes per instrument from TinySOL 6.0 fold 2, the existing
validation fold (prepare-extra.py). Cella et al., IRCAM, CC BY 4.0,
https://doi.org/10.5281/zenodo.3685367. Use only for calibration.
test-solo: 24 notes per instrument from separately recorded URMP tracks,
using the annotated note onset and duration. Local research evaluation only.
Bochen Li et al., Creating a Multitrack Classical Music Performance Dataset
for Multimodal Music Analysis, IEEE Transactions on Multimedia (2019),
https://labsites.rochester.edu/air/projects/URMP.html. URMP has no accordion.
Repeated notes per track are correlated. Use only aggregate results.
These controlled crops complement the real-upload benchmark.

The repo's 2026-10-31 data audit describes URMP as staged but unused.
The public scripts alone cannot rule out exposure by historical models.
"""
import argparse
import csv
import hashlib
import io
import json
import subprocess
import sys
import tarfile
import tempfile
from collections import defaultdict
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'audio-model'))
from labelmap import TINYSOL  # noqa: E402

TINY = 'dronefreak/TinySOL'
TINY_REV = '218ac1882a1854b27ab04030b773db0214fd6b1e'
URMP = 'Eredis02/URMP'
URMP_REV = '58177a0f0f816e621b3d5d304c5fd1a03c035a86'
SELECTION_SHA256 = {
    'valid': 'f59b0ebc593eb09b0224a81bc7afc50ccfac5fcaf21a571d56bc5b3a58fae774',
    'test': '016489dba89d9be1a6060340b0e03d4a9675f1e8ad62097f981afe9bf4e22716',
}
# URMP's generic 'sax' uses the same 'saxophone' label as TinySOL alto sax.
URMP_NAMES = {'bn': 'Bassoon', 'cl': 'Clarinet in Bb', 'db': 'Contrabass', 'fl': 'Flute',
              'hn': 'French Horn', 'ob': 'Oboe', 'sax': 'Alto Saxophone', 'tba': 'Bass Tuba',
              'tbn': 'Trombone', 'tpt': 'Trumpet in C', 'va': 'Viola', 'vc': 'Cello', 'vn': 'Violin'}
CONTROLS = ['synthesizer', 'synth bass', 'bird ambience', 'wind ambience', 'foley',
            'spoken phrase', 'snare', 'drums', 'percussion']
TAGS = sorted({t for tags in TINYSOL.values() for t in tags}) + CONTROLS


def rank(key):
    return hashlib.sha256(('dge-solo-v1:' + key).encode()).hexdigest()


def download(path, url, checksum=None):
    source = path
    if not path.is_file():
        source = path.with_suffix(path.suffix + '.part')
        subprocess.run(['curl', '-fsSL', '--retry', '3', '-o', str(source), url], check=True)
    if checksum:
        with source.open('rb') as handle:
            if hashlib.file_digest(handle, 'sha256').hexdigest() != checksum:
                raise ValueError(f'Unexpected SHA256 for {source}')
    if source != path:
        source.replace(path)
    return path


def crop(work, split, source, instrument, group, samples, rate):
    # No gain changes. Use at most 1.5 s of actual audio and taper the cut edges.
    pcm = samples[:round(rate * 1.5)].copy()
    if pcm.ndim != 1 or pcm.size < rate * .35 or not np.isfinite(pcm).all():
        raise ValueError(f'Invalid note {source}')
    fade = np.linspace(0, 1, round(rate * .005))
    pcm[:len(fade)] *= fade
    pcm[-len(fade):] *= fade[::-1]
    if np.mean(pcm**2) <= 1e-8:  # Same audibility threshold as analyzeDecodedMusic.
        raise ValueError(f'Silent note {source}')
    uid = f'{split}-solo-{rank(source)[:20]}'
    sf.write(work / 'audio' / (uid + '.wav'), pcm, rate, subtype='PCM_16')
    return {'id': 'orchestra:' + uid, 'artist': group,
            'labels': {'cat:' + t: int(t in TINYSOL[instrument]) for t in TAGS}}


def valid(work, cache):
    base = f'https://huggingface.co/datasets/{TINY}/resolve/{TINY_REV}/original/'
    metadata = download(cache / 'TinySOL_metadata.csv', base + 'TinySOL_metadata.csv',
                        '925727f1036cb3d574856470be6b04af5c9961102902a23cc8eafc7907d040da')
    archive = download(cache / 'TinySOL.tar.gz', base + 'TinySOL.tar.gz',
                       'a537e5de4f64edf0a56032369f66fc76adcb67db875e466f54cad2999e00364c')
    groups = defaultdict(list)
    with metadata.open() as f:
        for row in csv.DictReader(f):
            if row['Fold'] == '2':
                groups[row['Instrument (in full)']].append(row['Path'])
    wanted = {path: inst for inst, paths in groups.items() for path in sorted(paths, key=rank)[:18]}
    items = []
    with tarfile.open(archive, 'r|gz') as tar:
        for member in tar:
            path = member.name.removeprefix('./')
            if path in wanted:
                inst = wanted[path]
                x, rate = sf.read(io.BytesIO(tar.extractfile(member).read()), dtype='float32')
                items.append(crop(work, 'valid', path, inst, 'tinysol:' + inst, x, rate))
    if len(items) != 14 * 18:
        raise ValueError('Unexpected TinySOL fold or archive layout')
    return items


def choose_tracks(files):
    # Some arrangements reuse bit-identical tracks. Prefer different pieces,
    # never select a recording twice, and cap each instrument at three tracks.
    tracks = defaultdict(dict)
    for item in sorted(files, key=lambda x: x['rfilename']):
        path = item['rfilename']
        if '/AuSep_' in path:
            abbr = Path(path).name.split('_')[2]
            tracks[abbr].setdefault(item['lfs']['sha256'], path)
    for abbr in sorted(URMP_NAMES):
        seen = set()
        for path in sorted(tracks[abbr].values(), key=rank):
            piece = path.split('_')[1]
            if piece not in seen:
                seen.add(piece)
                yield abbr, path, piece
                if len(seen) == 3:
                    break


def choose_notes(text, count):
    # Keep onsets apart and vary pitch before repeating the same note.
    lines = sorted(text.strip().splitlines(), key=rank)
    selected = []
    pitches = set()
    for distinct in (True, False):
        for line in lines:
            start, frequency, length = map(float, line.split())
            length = min(length, 1.5)
            # Disjoint excerpts, with at least one second between onsets.
            if length < .35 or any(start < t + max(1., d) and t < start + max(1., length)
                                    for t, d in selected):
                continue
            pitch = round(12 * np.log2(frequency / 440))
            if distinct and pitch in pitches:
                continue
            pitches.add(pitch)
            selected.append((start, length))
            if len(selected) == count:
                return selected
    raise ValueError(f'Found only {len(selected)} of {count} required notes')


def test(work, cache):
    url = f'https://huggingface.co/api/datasets/{URMP}/revision/{URMP_REV}?blobs=true'
    catalog = json.loads(download(cache / 'urmp-files.json', url).read_text())
    if catalog['sha'] != URMP_REV:
        raise ValueError('Stale URMP catalog')
    files = catalog['siblings']
    info = {entry['rfilename']: entry for entry in files}
    tracks = list(choose_tracks(files))
    base = f'https://huggingface.co/datasets/{URMP}/resolve/{URMP_REV}/'
    items = []
    for abbr, path, piece in tracks:
        count = 24 // sum(code == abbr for code, _, _ in tracks)
        annotation = path.replace('/AuSep_', '/Notes_').replace('.wav', '.txt')
        notes = download(cache / Path(annotation).name, base + annotation)
        selected = choose_notes(notes.read_text(), count)
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            audio = download(Path(tmp) / 'stem.wav', base + path, info[path]['lfs']['sha256'])
            with sf.SoundFile(audio) as wav:
                rate = wav.samplerate
                for t, length in selected:
                    wav.seek(round(rate * t))
                    x = wav.read(round(rate * length), dtype='float32')
                    items.append(crop(work, 'test', f'{path}:{t}', URMP_NAMES[abbr], 'urmp:' + piece, x, rate))
        print(abbr, piece, count, flush=True)
    if len(items) != 24 * len(URMP_NAMES):
        raise ValueError('Incomplete URMP set')
    return items


def validate(work, split, items):
    selection = '\n'.join(sorted(i['id'] for i in items))
    if hashlib.sha256(selection.encode()).hexdigest() != SELECTION_SHA256[split]:
        raise ValueError('Unexpected note selection')
    digests = set()
    for item in items:
        audio = work / 'audio' / (item['id'].split(':', 1)[1] + '.wav')
        digest = hashlib.sha256(audio.read_bytes()).digest()
        if digest in digests:
            raise ValueError('Duplicate audio')
        digests.add(digest)


def build(work, split):
    name = split + '-solo'
    cache = work / 'orchestra'
    cache.mkdir(exist_ok=True, parents=True)
    (work / 'audio').mkdir(exist_ok=True)
    if split == 'valid':
        source, revision, items = TINY, TINY_REV, valid(work, cache)
    else:
        source, revision, items = URMP, URMP_REV, test(work, cache)
    validate(work, split, items)
    data = {'source': source, 'revision': revision, 'tags': TAGS, 'items': sorted(items, key=lambda i: i['id'])}
    (work / name).mkdir(exist_ok=True)
    (work / name / (name + '.json')).write_text(json.dumps(data))
    print(name, len(items), 'clips', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('split', choices=['valid', 'test', 'both'], nargs='?', default='both')
    args = parser.parse_args()
    for split in (['valid', 'test'] if args.split == 'both' else [args.split]):
        build(args.work, split)
