"""Prepare CNVVE clean v1.0 for local experiments on mouth sounds.

    python scripts/upload-tags/cnvve_data.py WORK/cnvve --download
    python scripts/upload-tags/cnvve_data.py WORK/cnvve

Use a private directory outside the checkout. The second command verifies
the preparation offline. Keep all audio and per-recording metadata there.
No inference runs here. The same source is listed as training material in
docs/evaluations/data-gaps-2026-10-31. The three partitions are internal
development splits. Never add them to the held-out listening comparisons.

The clean recordings are derived from the raw collection. Use only the clean
version. Each opaque group corresponds to the second filename token. There
are 48 such codes, while the authors report 42 participants. Holding codes
apart does not guarantee different people. Each code stays in one split.
"""
import argparse
from collections import Counter
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile

from catalog_freesound import digest, rank, sha, verify, write
from catalog_orchestra import fetch
from prepare import encoder

DOI = '10.18419/DARUS-3898'
API = 'https://darus.uni-stuttgart.de/api/'
QUERY = ':persistentId?persistentId=doi:' + DOI
SOURCE = 'https://doi.org/' + DOI
LICENCE = 'https://creativecommons.org/licenses/by/4.0/'
TITLE = 'CNVVE Dataset clean audio samples'
AUTHORS = ['Hedeshy, Ramin', 'Menges, Raphael', 'Staab, Steffen']
SEED = 'dge-cn-v1'
REVISION = '0f49d2cce8d5276fab09e4d473b9238d717cd9850cee91732856418bf0ab9cdf'
COUNTS = dict(ahem=137, confirm=174, continuous=156, decline=165, hush=153, psst=136)
SPLITS = ('train', 'calibration', 'validation')
RATE = 16000
RECORDS = '050832af4aa25d9953be5214915bfe124010c50983a6771f6ca147246bc4e8d0'


def entries(record):
    """Verify both the rights and exact file list before requesting the archive."""
    data = record['data']
    version = data['latestVersion']
    verify(data['persistentUrl'] == SOURCE and version['versionState'] == 'RELEASED'
           and (version['versionNumber'], version['versionMinorNumber']) == (1, 0)
           and version['id'] == 4396, 'Unexpected CNVVE release')
    license_info = version['license']
    verify(license_info['name'] == 'CC BY 4.0' and license_info['uri'] in (LICENCE.rstrip('/'),
           'http://creativecommons.org/licenses/by/4.0'), 'Unexpected licence')
    citation = {f['typeName']: f['value'] for f in version['metadataBlocks']['citation']['fields']}
    verify(citation['title'] == TITLE and [a['authorName']['value'] for a in citation['author']] == AUTHORS,
           'Unexpected credits')
    files = {}
    checksums = []
    for f in version['files']:
        name, kind, item = f['label'], f['directoryLabel'], f['dataFile']
        verify(f['restricted'] is False and f['datasetVersionId'] == version['id']
               and item['filename'] == name and item['directoryLabel'] == kind
               and kind in COUNTS and re.fullmatch(kind + r'_[0-9a-f]{8}_[a-zA-Z0-9_-]+_0\.wav', name)
               and item['contentType'] == 'audio/vnd.wave' and 0 < item['filesize'] < 300_000
               and item['checksum']['type'] == 'MD5', 'Invalid or restricted file')
        checksums.append((name, item['id'], item['checksum']['value']))
        files[kind + '/' + name] = item
    verify(sha(json.dumps(sorted(checksums), separators=(',', ':')).encode()) == REVISION
           and len(files) == len(checksums) and Counter(k.split('/')[0] for k in files) == COUNTS,
           'Changed recordings')
    return files


def partition(tokens):
    ordered = sorted(set(tokens), key=lambda token: rank(SEED, token))
    verify(len(ordered) == 48, 'Unexpected group count')
    return {token: SPLITS[0 if i < 32 else 1 if i < 40 else 2] for i, token in enumerate(ordered)}


def labels(kind):
    verify(kind in COUNTS, 'Unknown expression')
    truth = {'cat:vocal shush': int(kind == 'hush')}
    # "mm-hmm" and "mm-mm" are ambiguous for the merged vocal hum/vowel tag.
    if kind not in ('confirm', 'decline'):
        truth['cat:vocal hum'] = int(kind == 'continuous')
    return truth


def describe(raw, entry):
    import numpy as np
    import soundfile as sf

    verify(len(raw) == entry['filesize'] and
           hashlib.md5(raw, usedforsecurity=False).hexdigest() == entry['checksum']['value'],
           'Publisher checksum mismatch')
    with sf.SoundFile(io.BytesIO(raw)) as wav:
        verify((wav.format, wav.subtype, wav.samplerate, wav.channels) == ('WAV', 'FLOAT', RATE, 1),
               'Unexpected source format')
        samples = wav.read(dtype='float32')
        verify(len(samples) == len(wav) and len(samples) >= RATE // 10 and np.isfinite(samples).all()
               and np.mean(samples.astype(float) ** 2) >= 1e-8, 'Incomplete or silent source')
    return dict(sampleRate=RATE, frames=len(samples), seconds=len(samples) / RATE,
                sha256=sha(raw), pcmSha256=sha(samples.astype('<f4').tobytes()))


def check_rows(rows):
    for key in ('sourceId', 'id', 'sha256', 'pcmSha256'):
        verify(len({r[key] for r in rows}) == len(rows), 'Repeated ' + key)
    groups = {}
    for row in rows:
        verify(groups.setdefault(row['artist'], row['split']) == row['split'], 'Overlapping groups')
        verify(row['labels'] == labels(row['category']), 'Mismatched labels')


def unpack(directory, files, download):
    splits = partition(e['filename'].split('_')[1] for e in files.values())
    rows = []
    audio = directory / 'audio'
    if download:
        audio.mkdir(exist_ok=True)
    with ZipFile(directory / 'files-V1.zip') as archive:
        wavs = [z for z in archive.infolist() if z.filename.lower().endswith('.wav')]
        verify(len(wavs) == len(files) and {z.filename for z in wavs} == files.keys(), 'Wrong archive members')
        for name, e in sorted(files.items()):
            verify(archive.getinfo(name).file_size == e['filesize'], 'Unexpected member size')
            raw = archive.read(name)
            info = describe(raw, e)
            token, kind = e['filename'].split('_')[1], e['directoryLabel']
            key = rank(SEED, str(e['id']))[:20]
            target = audio / (key + '.wav')
            if download and not target.exists():
                target.write_bytes(raw)
            verify(sha(target.read_bytes()) == info['sha256'], 'Changed audio')
            rows.append(dict(id='cnvve:' + key, artist='cnvve:' + rank(SEED, token)[:16],
                             category=kind, split=splits[token], labels=labels(kind), sourceId=e['id'], **info))
    check_rows(rows)
    return sorted(rows, key=lambda r: r['id'])


def summary(rows):
    return dict(clips=len(rows), groups=len({r['artist'] for r in rows}), seconds=sum(r['frames'] for r in rows) / RATE,
                oneShots=sum(r['seconds'] <= 2.25 for r in rows), categories=dict(Counter(r['category'] for r in rows)),
                groupsByCategory={c: len({r['artist'] for r in rows if r['category'] == c}) for c in COUNTS})


def outputs(directory, rows):
    verify(digest(rows) == RECORDS, 'Changed audio or split')
    credit = dict(title=TITLE, authors=AUTHORS, source=SOURCE, year=2024, publisher='DaRUS', version='1.0',
                  license=LICENCE, paper='https://doi.org/10.21437/Interspeech.2023-201',
                  changes='Original clean WAV bytes. Opaque filenames, internal splits and derived tag labels.')
    base = dict(source=SOURCE, license=LICENCE, attribution=credit, seed=SEED, revision=REVISION,
                recordsSha256=RECORDS, encoder=encoder(), tags=['vocal shush', 'vocal hum'])
    clips = [dict(id=r['id'], path=str(directory / 'audio' / (r['id'].split(':')[1] + '.wav'))) for r in rows]
    products = {'items.json': dict(base, items=rows), 'manifest.json': dict(clips=clips)}
    report = summary(rows)
    report['splits'] = {}
    for key in SPLITS:
        subset = [r for r in rows if r['split'] == key]
        products[key + '.json'] = dict(base, items=subset)
        report['splits'][key] = summary(subset)
    products['coverage.json'] = report
    products['credits.json'] = credit
    return products


def build(directory, download):
    directory = directory.resolve()
    verify(not directory.is_relative_to(Path(__file__).resolve().parents[2]), 'Keep audio outside the checkout')
    metadata = directory / 'publisher.json'
    bundle = directory / 'files-V1.zip'
    if download:
        directory.mkdir(parents=True, exist_ok=True)
        fetch(metadata, API + 'datasets/' + QUERY, 1_700_000)
    files = entries(json.loads(metadata.read_text()))
    if download and not bundle.exists():
        part = bundle.with_suffix('.zip.part')
        subprocess.run(['curl', '-q', '-fsSL', '--proto', '=https', '--connect-timeout', '15', '--max-time', '420',
                        '--retry', '2', '--max-filesize', '52000000', API + 'access/dataset/' + QUERY, '-o', str(part)],
                       check=True)
        part.replace(bundle)
    rows = unpack(directory, files, download)
    products = outputs(directory, rows)
    # Embedding jobs resume by recording ID. Do not let stale entries survive.
    if any(directory.glob('*.jsonl')):
        verify(json.loads((directory / 'items.json').read_text()) == products['items.json'],
               'Use a fresh directory for a changed run')
    for name, data in products.items():
        dest = directory / name
        if download and not dest.exists():
            write(dest, data)
        verify(json.loads(dest.read_text()) == data, 'Changed ' + name)
    return products['coverage.json']


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--download', action='store_true')
    args = parser.parse_args()
    print(json.dumps(build(args.directory, args.download), indent=2))
