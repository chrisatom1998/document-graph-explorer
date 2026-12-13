"""Prepare a separate test of isolated drum hits from pinned public sample banks.

Use --fetch to cache the exact sources. Use --prepare to write the audio and
references. With no flag, verify the complete set without network access.
All audio, derived sources, notices and per-clip decisions stay outside Git.
"""
import argparse
from collections import Counter
import hashlib
import io
import json
import math
from pathlib import Path
import re
from urllib.parse import quote

from catalog_freesound import RATE, sha, verify, verify_audio
from catalog_listen import canonical, load
from catalog_pedals import read

SOURCES = 'a6376c1026c8726f168fb070e9919993bcd8c9b23b92ff5e332cb649f3a3c046'
SOURCE_PATH = Path(__file__).with_name('hi-hat-sources.json')
LIMIT = int(RATE * 2.25)
TAGS = ['hi-hat', 'cymbal', 'kick', 'snare']


def banks():
    data = load(SOURCE_PATH, SOURCES)
    verify(len(data) == len({r['kit'] for r in data}) == 12, 'Missing drum kit')
    verify(len({r['group'] for r in data}) == 9, 'Incorrect source grouping')
    hits = [value for bank in data for values in bank['hits'].values() for value in values]
    verify(len(hits) == len(set(hits)) == 528 and all(re.fullmatch('[a-f0-9]{40}', v) for v in hits),
           'Missing or repeated take')
    for bank in data:
        verify(bank['license'] in ('CC0-1.0', 'CC-BY-4.0', 'MIT'), 'Unverified license')
    return data


def git_blob(data):
    prefix = f'blob {len(data)}'.encode() + b'\0'
    return hashlib.sha1(prefix + data, usedforsecurity=False).hexdigest()


def sources(folder, bank, fetch, *, max_bytes=2_000_000):
    """Resolve only the selected file hashes under the pinned revision."""
    cache = folder / 'cache'
    repo, rev = bank['repo'], bank['revision']
    url = f'https://api.github.com/repos/{repo}/git/trees/{rev}?recursive=1'
    tree = json.loads(read(cache / (bank['kit'] + '.tree'), url, 5_000_000, fetch))
    verify(tree['sha'] == rev and not tree['truncated'], 'Different or incomplete repository tree')
    blobs = [f for f in tree['tree'] if f['type'] == 'blob']
    counts = Counter(r['sha'] for r in blobs)
    by_id = {r['sha']: r for r in blobs}
    for drum, selected in bank['hits'].items():
        for key in selected:
            verify(counts[key] == 1, 'Expected one source per take')
            record = by_id[key]
            path, size = record['path'], record['size']
            verify(0 < size <= max_bytes and Path(path).suffix.lower() in ('.flac', '.wav')
                   and '..' not in Path(path).parts and not Path(path).is_absolute(), 'Invalid hit')
            url = f'https://raw.githubusercontent.com/{repo}/{rev}/' + quote(path)
            raw = read(cache / key, url, size, fetch)
            verify(len(raw) == size and git_blob(raw) == key, 'Wrong Git blob for ' + key)
            yield drum, key, url, raw


def pcm(data):
    import numpy as np
    import soundfile as sf
    from scipy.signal import resample_poly

    samples, rate = sf.read(io.BytesIO(data), always_2d=True)
    verify(samples.shape[1] in (1, 2) and 8000 <= rate <= 192000 and 0 < len(samples) < 60 * rate
           and np.isfinite(samples).all(), 'Bad sample format')
    mono = samples.mean(axis=1)
    if rate != RATE:
        divisor = math.gcd(rate, RATE)
        mono = resample_poly(mono, RATE // divisor, rate // divisor)
    cropped = len(mono) > LIMIT
    if cropped:
        mono = mono[:LIMIT].copy()
        fade = RATE // 100
        mono[-fade:] *= np.linspace(1., 0., fade)
    verify(np.mean(mono ** 2) > 1e-10, 'Silent hit')
    return np.rint(np.clip(mono, -1., 1.) * 32767).astype('<i2'), cropped


def references(drum):
    if drum.endswith(' cymbal'):
        verify(drum in ('ride cymbal', 'crash cymbal', 'splash cymbal'), 'Unknown cymbal')
        drum = 'cymbal'
    # A snare rimshot or an electronic clap can include a snare.
    return {'cat:' + tag: int(tag == drum) for tag in TAGS
            if not (tag == 'snare' and drum in ('rimshot', 'clap'))}


def collect(folder, bank, write):
    import soundfile as sf

    for drum, key, url, raw in sources(folder, bank, False):
        audio, cropped = pcm(raw)
        path = folder / 'audio' / (key + '.flac')
        if write and not path.exists():
            sf.write(path, audio, RATE, subtype='PCM_16', compression_level=.3)
        row = dict(id='hats:' + key, artist=bank['group'], kit=bank['kit'], kind=bank['kind'], drum=drum,
                   labels=references(drum), seconds=len(audio) / RATE, cropped=cropped,
                   url=url, sourceSha256=sha(raw), pcmSha256=sha(audio.tobytes()), sha256=sha(path.read_bytes()))
        verify_audio(path, row)
        yield row


def prepare(work, fetch=False, write=False):
    folder = work / 'catalog-hats'
    verify(not folder.resolve().is_relative_to(Path(__file__).resolve().parents[2]), 'Keep samples outside Git')
    if fetch:
        (folder / 'cache').mkdir(parents=True, exist_ok=True)
        for bank in banks():
            print(bank['kit'], sum(1 for _ in sources(folder, bank, True)), flush=True)
        return
    if write:
        (folder / 'audio').mkdir(parents=True, exist_ok=True)
    items = [r for bank in banks() for r in collect(folder, bank, write)]
    verify(len(items) == len({r['pcmSha256'] for r in items}) == 528, 'Missing or duplicate audio')
    data = canonical(dict(items=items, tags=TAGS, sources=SOURCES))
    path = folder / 'test.json'
    if write and not path.exists():
        path.write_bytes(data)
    verify(path.read_bytes() == data, 'Changed drum test')
    print(len(items), 'drum clips', sha(data), 'cropped', sum(r['cropped'] for r in items))
    return items


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    flags = parser.add_mutually_exclusive_group()
    flags.add_argument('--fetch', action='store_true')
    flags.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    prepare(args.work, args.fetch, args.prepare)
