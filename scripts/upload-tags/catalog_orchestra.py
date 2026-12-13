"""Prepare the test-only acoustic controls outside Git, without inference.

    python scripts/upload-tags/catalog_orchestra.py WORK --download
    python scripts/upload-tags/catalog_orchestra.py WORK

Run after catalog.mjs and transfer.py --download. The reference conversion
used curl, FFmpeg 7.1.5, NumPy and soundfile 0.14.0 with libsndfile 1.2.2.
The second command verifies the frozen manifest and its FLAC files offline.
Keep the recordings, credit notices, source paths and per-item labels
in WORK/catalog-orchestra. Only aggregate
coverage is suitable for sharing. These probes must not be used for fitting.

ChoraleBricks 1.1 (CC BY 4.0) supplies isolated performances of ten chorales.
Use the original tracks, never the detuned or normalized duplicates. Each
piece has an oboe, flute and clarinet on the same part and an English horn
on a different part. The English horn belongs to the oboe family. Its oboe
label stays unknown. Preserve short performances and take the first 30 s
of any longer one.

Three CC0 libraries supply intact acoustic samples, never MIDI renders.
Match bowed sustain, bowed staccato and pizzicato by pitch on the cello,
and bowed sustain versus pizzicato on double bass. Match five actual snare
rolls with single center hits, rimshots and low tom hits at five intensity
levels using one stereo mic position. Use no auxiliary percussion.

The historical pipeline used other libraries by some of these publishers
(Big Little Bass, VCSL and VSCO 2 CE). No direct use of these four collections
was identified in the public training scripts. Private or upstream training
exposure remains unknown. Repeated notes, players and pieces are correlated.
"""
import argparse
from collections import Counter
import io
import json
from pathlib import Path
import struct
import subprocess
from zipfile import ZipFile
import zlib

from catalog_freesound import RATE, SECONDS, digest, prior_pcm, rank, sha, verify, verify_audio, vocabulary, write

RECORD = 'https://zenodo.org/api/records/20849469'
ARCHIVE = '01_AudioAndAnnotations.zip'
ZIP_SIZE = 1_157_617_569
TAIL_SIZE = 700_000
TAIL_SHA = '62d7a577b5bd3d2b37f5ac6c56fb9a9fe118b8b6bdcd084ca2620169f224d2b5'
INSTRUMENTS = {'01_fl': 'flute', '01_ob': 'oboe', '01_cl': 'clarinet', '02_eh': 'english horn'}
# Pinned commits, credit files and checksums. Sample paths follow the layouts
# of these revisions. The cello library's pizzicato directory has a typo.
LIBRARIES = {
    'cello': ('karoryfer-bigcat.cello', '6fd75fbfc1dbb3109bf26220ba1adea46188a18b', 'readme.txt',
              'b16bba9b900a0d69f665c0e9ef0010f5f039e27a883aebe4f0b245335a93683c'),
    'double bass': ('karoryfer.meatbass', 'ac9e859564bda286ab5ec672d00ff1aa2fef2895', 'readme.txt',
                    '7d70e2dc92ff38cab3248fe6f40ed0830f98a2a3b51ba23dcf9b852775e83818'),
    'kit': ('virtuosity_drums', '9f04cf9a734527edfbb0a4eee1f674e45bbf71bc', 'README.md',
            '53e3b1fecbbc9b71db173543b6204251b9f2363dac036aaaa7db3da7091b781a'),
}
CC0 = 'a2010f343487d3f7618affe54f789f5487602331c0a8d03f49e9a7c547cf0499'


def sample_plan():
    """Select one attack per pitch and technique, one performance per drum layer."""
    for i, pitch in enumerate(key + octave for octave in '12' for key in ('C', 'Eb', 'Gb', 'A')):
        dynamic = ('mf', 'mp', 'f')[i % 3]
        take = i % 4 + 1
        bow = ('d', 'g')[i % 2]
        yield 'cello', 'sustain', f'Samples/sus/{pitch}_{dynamic}_{bow}.wav'
        yield 'cello', 'staccato', f'Samples/staccato/{pitch}_{dynamic}_{take}.wav'
        yield 'cello', 'pizzicato', f'Samples/pizzcato/{pitch}_{take}.wav'
        # Only the first three bowed layers are consistently sustained.
        level = i % 3 + 1
        bow = ('down', 'up')[i % 2]
        yield 'double bass', 'sustain', f'Samples/arco/{pitch.lower()}_vl{level}_{bow}.wav'
        yield 'double bass', 'pizzicato', f'Samples/pizz/{pitch.lower()}_vl{level}_rr{take}.wav'
    for drum, attack, layers in [('snare', 'roll', 5), ('snare', 'center', 36),
                                 ('snare', 'rimshot', 12), ('ltom', 'center', 16)]:
        for i in range(5):
            layer = 1 + (2 * i + 1) * layers // 10
            ext = 'wav' if attack == 'roll' else 'flac'
            path = f'Samples/mid/{drum}/mid_{drum}_{attack}_vl{layer}.{ext}'
            yield 'kit', 'tom' if drum == 'ltom' else attack, path


def sample_url(library, path):
    repo, revision, _, _ = LIBRARIES[library]
    return f'https://raw.githubusercontent.com/sfzinstruments/{repo}/{revision}/{path}'


def labels(library, kind):
    """Compare like with like. Unrelated labels and ambiguous absences stay unknown."""
    if library == 'winds':
        verify(kind in INSTRUMENTS.values(), 'Unexpected wind')
        truth = {key: kind == key for key in ('oboe', 'clarinet', 'flute')}
        if kind == 'english horn':
            del truth['oboe']
    elif library in ('cello', 'double bass'):
        verify(kind in ('pizzicato', 'sustain') or (kind == 'staccato' and library == 'cello'),
               'Unexpected string technique')
        truth = {'cello': library == 'cello', 'double bass': library == 'double bass',
                 'plucked': kind == 'pizzicato'}
        # A pizzicato may sound detached or ring out. Neither is specified.
        if kind != 'pizzicato':
            truth.update(sustained=kind == 'sustain', staccato=kind == 'staccato')
    else:
        verify(library == 'kit' and kind in ('roll', 'center', 'rimshot', 'tom'), 'Unexpected drum technique')
        # The publisher identifies continuous rolls. The five levels are
        # separate recordings, with no requirement for a crescendo within one.
        truth = {'snare roll': kind == 'roll', 'rolling': kind == 'roll', 'tom': kind == 'tom',
                 'rimshot': kind == 'rimshot'}
        if kind != 'roll':
            truth['snare'] = kind != 'tom'
    return {'cat:' + key: int(value) for key, value in truth.items()}


def wind_plan(tail, instruments=INSTRUMENTS):
    """Read only the end of the ZIP and the byte ranges for the selected members."""
    verify(sha(tail) == TAIL_SHA, 'Unexpected archive directory')
    with ZipFile(io.BytesIO(tail)) as archive:
        members = archive.infolist()
    pieces = {}
    for entry, following in zip(members, members[1:]):
        parts = entry.filename.split('/')
        if len(parts) != 4 or parts[2] != 'tracks' or not parts[3].endswith('.wav'):
            continue
        instrument = instruments.get(parts[3][:-4])
        if not instrument:
            continue
        voices = pieces.setdefault(parts[1], set())
        verify(instrument not in voices, 'Repeated wind part')
        voices.add(instrument)
        # zipfile reports the offsets relative to the supplied tail.
        start = ZIP_SIZE - len(tail) + entry.header_offset
        size = following.header_offset - entry.header_offset
        verify(entry.compress_type == 8 and entry.flag_bits == 0 and 0 < entry.file_size < 6_000_000
               and 0 < entry.compress_size < size < 5_000_000 and 0 <= start < start + size <= ZIP_SIZE,
               'Invalid ZIP member')
        yield dict(library='winds', kind=instrument, path=entry.filename, start=start, size=size,
                   expanded=entry.file_size, crc=entry.CRC, compressed=entry.compress_size)
    verify(len(pieces) == 10 and all(len(voices) == len(instruments) for voices in pieces.values()), 'Missing matched winds')


def extract(data, entry):
    verify(len(data) == entry['size'] and len(data) >= 30 and data[:4] == b'PK\x03\x04', 'Invalid ZIP range')
    length, extra = struct.unpack_from('<HH', data, 26)
    verify(data[30:30 + length] == entry['path'].encode(), 'Wrong ZIP member')
    body = data[30 + length + extra:]
    verify(len(body) == entry['compressed'], 'Wrong compressed length')
    decoder = zlib.decompressobj(-15)
    result = decoder.decompress(body, entry['expanded'] + 1)
    verify(decoder.eof and not decoder.unused_data and len(result) == entry['expanded']
           and zlib.crc32(result) == entry['crc'], 'Corrupt ZIP member')
    return result


def fetch(path, url, limit, start=None):
    if not path.is_file():
        command = ['curl', '-q', '-fsS', '--proto', '=https', '--max-filesize', str(limit),
                   '--connect-timeout', '15', '--max-time', '100', '--retry', '3']
        if start is not None:
            command += ['--range', f'{start}-{start + limit - 1}']
        data = subprocess.check_output([*command, url])
        verify(0 < len(data) <= limit and (start is None or len(data) == limit), 'Incomplete download')
        temporary = path.with_name(path.name + '.part')
        temporary.write_bytes(data)
        temporary.replace(path)
    size = path.stat().st_size
    verify(0 < size <= limit and (start is None or size == limit), 'Invalid cached length')
    return path.read_bytes()


def notices(directory):
    record = json.loads(fetch(directory / 'publisher.json', RECORD, 250_000))
    meta = record['metadata']
    files = [row for row in record['files'] if row['key'] == ARCHIVE]
    verify(meta['license']['id'] == 'cc-by-4.0' and meta['version'] == '1.1.0' and len(files) == 1
           and files[0]['size'] == ZIP_SIZE and files[0]['checksum'] == 'md5:297f56cd78be1b3277a437c7206cfb7c',
           'Unexpected wind release or licence')
    sources = dict(winds=dict(title=meta['title'], licence='https://creativecommons.org/licenses/by/4.0/',
                              url='https://doi.org/' + record['doi'], article='https://doi.org/10.5334/tismir.252',
                              creators=[r['name'] for r in meta['creators']], version=meta['version']))
    for library, (repo, revision, readme, checksum) in LIBRARIES.items():
        licence = fetch(directory / (repo + '.LICENSE'), sample_url(library, 'LICENSE'), 100_000)
        credits = fetch(directory / (repo + '.' + readme), sample_url(library, readme), 100_000)
        verify(sha(licence) == CC0 and sha(credits) == checksum, 'Unexpected licence or credits')
        sources[library] = dict(licence='https://creativecommons.org/publicdomain/zero/1.0/',
                                url=f'https://github.com/sfzinstruments/{repo}/tree/{revision}',
                                credits=credits.decode())
    return sources


def encode(raw, entry, audio, *, excerpt=None, source_rates=None):
    import numpy as np
    import soundfile as sf

    if source_rates is None:
        source_rates = (RATE, 48000)
    info = sf.info(io.BytesIO(raw))
    if excerpt is not None:
        verify(0 < excerpt <= SECONDS and info.duration >= excerpt, 'Invalid excerpt')
    verify(info.channels in (1, 2) and info.samplerate in source_rates and info.format in ('WAV', 'FLAC')
           and 0 < info.duration < (90 if excerpt is not None else 61), 'Unexpected source audio')
    # Decode the whole file to check length before any excerpt. No gain
    # changes or extra silence. Discard embedded metadata.
    pcm = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1',
                                   '-f', info.format.lower(), '-i', 'pipe:0', '-map', '0:a:0', '-ac', '1',
                                   '-ar', str(RATE), '-f', 's16le', 'pipe:1'], input=raw, timeout=30)
    verify(abs(len(pcm) / 2 - info.duration * RATE) <= 1, 'Incomplete audio')
    length = (excerpt or SECONDS) * RATE * 2
    cropped = len(pcm) > length
    verify(not cropped or entry['library'] == 'winds' or excerpt is not None, 'Unexpected excerpt')
    pcm = pcm[:length]
    samples = np.frombuffer(pcm, dtype='<i2')
    verify(np.mean((samples.astype(float) / 32768) ** 2) > 1e-8, 'Silent clip')
    sf.write(audio, samples, RATE, subtype='PCM_16', compression_level=0.3)
    result = dict(seconds=len(samples) / RATE, cropped=cropped, sourceSeconds=info.duration,
                  sourceSha256=sha(raw), sha256=sha(audio.read_bytes()), pcmSha256=sha(pcm))
    verify_audio(audio, result)
    return result


def plan(directory):
    tail = fetch(directory / (ARCHIVE + '.suffix'), f'{RECORD}/files/{ARCHIVE}/content',
                 TAIL_SIZE, ZIP_SIZE - TAIL_SIZE)
    entries = list(wind_plan(tail))
    entries.extend(dict(library=library, kind=kind, path=path) for library, kind, path in sample_plan())
    return entries


def collect(directory, entries):
    audio = directory / 'audio'
    audio.mkdir(exist_ok=True)
    cache = directory / 'cache'
    cache.mkdir(exist_ok=True)
    rows = []
    for i, entry in enumerate(entries, 1):
        library = entry['library']
        key = rank(library, entry['path'])[:20]
        if library == 'winds':
            url = f'{RECORD}/files/{ARCHIVE}/content'
            source = cache / (str(entry['start']) + '.bin')
            raw = extract(fetch(source, url, entry['size'], entry['start']), entry)
        else:
            url = sample_url(library, entry['path'])
            source = cache / (key + '.source')
            raw = fetch(source, url, 5_000_000)
        result = encode(raw, entry, audio / (key + '.flac'))
        rows.append(dict(entry, id='orchestra:' + key, artist='orchestra:' + rank(library)[:16],
                         url=url, labels=labels(library, entry['kind']), **result))
        if i % 10 == 0:
            print(i, 'recordings converted', flush=True)
    return rows


def manifest(rows):
    fields = ['id', 'artist', 'labels', 'seconds', 'cropped', 'sha256', 'pcmSha256']
    items = [{k: row[k] for k in fields} for row in rows]
    tags = sorted({key.removeprefix('cat:') for row in items for key in row['labels']})
    return dict(items=items, tags=tags)


def coverage(rows):
    by_label = {}
    for tag in manifest(rows)['tags']:
        values = Counter(r['labels'].get('cat:' + tag) for r in rows)
        verify(values[1] and values[0], 'Every reported label needs both positive and negative controls')
        by_label[tag] = dict(positives=values[1], negatives=values[0])
    return dict(clips=len(rows), groups=len({r['artist'] for r in rows}), cropped=sum(r['cropped'] for r in rows),
                byLabel=by_label, labels=len(by_label), resultSha256=digest(rows))


PLAN = '3950fde9d4673f11d6da5f788336afba3bfb39499470f458786b1f2d0c9ca870'
CREDITS = '548ce9d3895da585f6f64cf523fbda48239c51ddd057873ea8c80d54d78a0e9b'
RECORDS = '645a48b5f3eee0e7e139113b557243324deefcd308367a16d30f1bf945ed370c'
TEST = 'd7a235efdac3c8eed9836011dd73a03851c2aa5aa990ffaf40915741cb8a8d7d'


def check(rows, seen, allowed):
    for key in ('id', 'sourceSha256', 'pcmSha256'):
        verify(len({r[key] for r in rows}) == len(rows), 'Repeated ' + key)
    verify(not seen.intersection(r['pcmSha256'] for r in rows), 'Recording used in another set')
    for row in rows:
        truth = row['labels']
        verify(truth == labels(row['library'], row['kind']) and truth.keys() <= allowed
               and all(type(v) is int and v in (0, 1) for v in truth.values()), 'Unexpected truth')
        verify(0 < row['seconds'] <= SECONDS and abs(row['seconds'] - min(SECONDS, row['sourceSeconds'])) <= 1 / RATE
               and row['cropped'] == (row['sourceSeconds'] > SECONDS)
               and (not row['cropped'] or row['library'] == 'winds'), 'Unexpected excerpt')


def verify_set(work, sources, rows):
    verify(digest(sources) == CREDITS and digest(rows) == RECORDS, 'Changed sources or recordings')
    allowed = {'cat:' + key for key in vocabulary(work)[0].values()}
    seen = prior_pcm(work)
    for name in ('freesound', 'extra', 'synthetic'):
        for split in ('dev', 'test'):
            path = work / ('catalog-' + name) / (split + '.json')
            if path.is_file():
                seen.update(r['pcmSha256'] for r in json.loads(path.read_text())['items'])
    check(rows, seen, allowed)
    for row in rows:
        key = row['id'].partition(':')[2]
        verify_audio(work / 'catalog-orchestra' / 'audio' / (key + '.flac'), row)
    return dict(coverage(rows), selectionSha256=PLAN, testSha256=TEST, noticesSha256=CREDITS,
                seconds=sum(row['seconds'] for row in rows), intact=sum(not row['cropped'] for row in rows),
                scope='Matched acoustic controls only. Repeated performers, pieces and notes are correlated.',
                rolls='Physical snare rolls across five intensity levels. No crescendo is inferred.')


def prepare(work):
    directory = work / 'catalog-orchestra'
    directory.mkdir(exist_ok=True)
    sources = notices(directory)
    verify(digest(sources) == CREDITS, 'Changed sources or credits')
    entries = plan(directory)
    verify(digest(entries) == PLAN, 'Changed sample selection')
    rows = collect(directory, entries)
    report = verify_set(work, sources, rows)
    write(directory / 'provenance.json', dict(report, sources=sources, items=rows))
    write(directory / 'coverage.json', report)
    (directory / 'README.md').write_text('# Acoustic controls\n\n' + __doc__ + '''
Keep this folder private. See provenance.json for credits, licence links,
publisher URLs, original paths, durations and checksums. The only changes
are mono 44,100 Hz 16-bit FLAC conversion and the marked 30-second prefixes.
No loop, articulation scripting or additional processing was applied.

Only compare labels in coverage.json on their explicitly marked examples.
Wind instruments are compared with other winds. The strings compare
cello with double bass, pizzicato with bowing, and bowed staccato with
sustained bowing. A pizzicato has unknown sustain and staccato labels.
Each staccato sample contains one attack. Note spacing is untested.
The drum recordings compare snare rolls, single hits, rimshots and toms.
Rolls at different intensities do not establish a crescendo. The snare
hit label stays unknown on rolls. Group by source collection, never by note.
''')
    write(directory / 'test.json', manifest(rows))


def verify_saved(work):
    directory = work / 'catalog-orchestra'
    data = json.loads((directory / 'provenance.json').read_text())
    rows, sources = data.pop('items'), data.pop('sources')
    report = verify_set(work, sources, rows)
    verify(data == report == json.loads((directory / 'coverage.json').read_text()), 'Changed report')
    raw = (directory / 'test.json').read_bytes()
    verify(sha(raw) == TEST and json.loads(raw) == manifest(rows), 'Changed test manifest')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    args = parser.parse_args()
    verify(not (args.work / 'catalog-orchestra').resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep audio and metadata outside the repository')
    if args.download and not (args.work / 'catalog-orchestra/test.json').exists():
        prepare(args.work)
    print(json.dumps(verify_saved(args.work), indent=2))
