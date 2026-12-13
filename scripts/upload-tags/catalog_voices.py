"""Test-only singing and shushing controls. Keep all recordings outside Git.

    python scripts/upload-tags/catalog_voices.py WORK --download
    python scripts/upload-tags/catalog_voices.py WORK

Run after catalog.mjs and transfer.py. The second command verifies saved
artifacts offline. Reference codecs are FFmpeg 7.1.5, soundfile 0.14.0
and libsndfile 1.2.2. No fitting or model inference. Share aggregates only.

The Jingju a Cappella Recordings Collection (JaCRC 2.0, CC BY 4.0 for
newly recorded performances) provides isolated singers and corresponding
live jinghu recorded in another room. Compare each first annotated lyric
line against the very same time interval on that bowed instrument. Use
studio recordings from NACTA and UPF only. Omit student recordings, third
party recordings, commercial sources and duplicate works. Up to two works
per singer, preferring smaller recordings to bound the download. Both
labels test the same contrast. This cannot establish whether a tagger
distinguishes solo singing from a voice over musical accompaniment.

Joseph Sardin's BigSoundBank recordings (CC0) compare three requests for
quiet with two blows and a sigh through the mouth. Count each take once.
This is one creator, shared with other BigSoundBank probes.

No direct use of these sources was found in the public training scripts.
Prior private and upstream model exposure cannot be ruled out.
"""
import argparse
from collections import Counter, defaultdict
import csv
import io
import json
from pathlib import Path
import re
import subprocess
import tempfile
from zipfile import ZipFile

from catalog_freesound import RATE, SECONDS, digest, load, prior_pcm, rank, sha, verify, verify_audio, vocabulary, write
from catalog_orchestra import coverage, encode, extract, fetch, manifest

RECORD = 'https://zenodo.org/api/records/6536490'
ARCHIVE = 'JaCRC-recordings.zip'
ZIP_SIZE = 7_113_098_439
TAIL_SIZE = 196_608
TAIL_SHA = '1cc5a73a2b0a2cf0cc2a0900d099b0ad571d9e6725a38b226d18d3609b619992'
ANNOTATIONS = 'JaCRC-annotations.zip'
INDEX = 'JaCRC-recordings-info.csv'
NOTICES = {
    'AUTHORS.txt': '43551bf7b41ef10ba6c14bcd625a2bedf81f5b24771890cc3e399b75e5afe37f',
    'README.txt': '7d6bde50184d4747f909ececcfd398b48eb35621f095ff7eb066fc3107be435d',
    INDEX: 'b64bc81d3f9b008c9b6c3258e28ab6e6bb3581affbf36cb7bd8640b31ae25de7',
    ANNOTATIONS: '3c6dbd74efe42cf9ff578a4ed3a07328da038df20bb7891b218a7d4ea47fb867',
}
BANK = 'https://bigsoundbank.com'
TAKES = {
    '1075': ('hush-short-man', 'shush'),
    '1076': ('hush-long-man', 'shush'),
    '1077': ('hush-long-man', 'shush'),
    '1602': ('blow-hard-1', 'blow'),
    '1603': ('blow-hard-2', 'blow'),
    '1405': ('sigh-by-the-mouth', 'sigh'),
}
PLAN = '6abbbe90ecfed46430d884674911a4354e1006575f6101376e40eb946ecb2538'
CREDITS = '94a00a99129176b8799b65ea76a1a255ecba5406dc74f42945b0612a995763a3'
RECORDS = '6e625d4f5faa045eecc6d39b6cfa677021e047a51bd1ffb7364a5c93232aca57'
TEST = '06013c5be75d6317f6dc0a5ce7904f1f698952ab5559d9cf1401feb8f86f77ed'


def bank_credit(number, page, html):
    documents = re.findall(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', html, re.S)
    items = [x for x in map(json.loads, documents) if isinstance(x, dict) and x.get('@type') == 'AudioObject']
    verify(len(items) == 1 and 'CC0 (public domain)' in html, 'Missing CC0 notice or recording')
    item = items[0]
    verify(item['url'] == page and item['license'] == BANK + '/licenses.html'
           and item['author']['name'] == 'Joseph Sardin' and any(
               fmt['contentUrl'] == f'{BANK}/UPLOAD/bwf-en/{number}.wav' for fmt in item['encoding']),
           'Changed BigSoundBank source or licence')
    return dict(page=page, description=item['description'])


def notices(directory):
    record = json.loads(fetch(directory / 'publisher.json', RECORD, 100_000))
    meta = record['metadata']
    archive = next(f for f in record['files'] if f['key'] == ARCHIVE)
    verify(record['doi'] == '10.5281/zenodo.6536490' and meta['version'] == '2.0'
           and meta['license']['id'] == 'cc-by-4.0' and archive['size'] == ZIP_SIZE
           and archive['checksum'] == 'md5:f9818e1d3640e94e12e67b0d9cb9ef55', 'Changed JaCRC release')
    for name, checksum in NOTICES.items():
        data = fetch(directory / name, f'{RECORD}/files/{name}/content', 3_500_000)
        verify(sha(data) == checksum, 'Changed JaCRC credits, terms or metadata')
    jingju = dict(title=meta['title'], version=meta['version'], url='https://doi.org/' + record['doi'],
                  creators=[r['name'] for r in meta['creators']], credits=(directory / 'AUTHORS.txt').read_text(),
                  files=NOTICES, licence='https://creativecommons.org/licenses/by/4.0/',
                  scope='New NACTA and UPF recordings only. See README.txt and the recording index.')
    bank = dict(creator='Joseph Sardin', licence='https://creativecommons.org/publicdomain/zero/1.0/',
                terms=BANK + '/licenses.html', takes={})
    for number, (slug, _) in TAKES.items():
        page = f'{BANK}/{slug}-s{number}.html'
        html = fetch(directory / (number + '.html'), page, 300_000).decode()
        bank['takes'][number] = bank_credit(number, page, html)
    return dict(jingju=jingju, bigsoundbank=bank)


class ZipSuffix(io.BytesIO):
    """ZIP64 locators use absolute byte positions, even in the archive suffix."""

    def __init__(self, tail, size):
        super().__init__(tail)
        self.offset = size - len(tail)

    def tell(self):
        return self.offset + super().tell()

    def seek(self, position, whence=0):
        return self.offset + super().seek(position - self.offset if whence == 0 else position, whence)


def candidates(index, annotations, members):
    """Only the publisher's new studio sessions with a paired live instrument."""
    folders = {'UPF': '1-phrase-syllable-phoneme', 'NACTA': '2-phrase-syllable'}
    for row in index:
        site = row['source']
        if site not in folders or row['phrase'] != 'yes' or row['accompaniment'] != 'yes':
            continue
        name = row['file name'].removesuffix('.wav')
        if not re.fullmatch(r'[\w-]+-' + site.lower() + r'(?:-T)?', name):
            continue
        annotation = f'JaCRC-annotations/{folders[site]}/{name}_phrase.txt'
        if annotation not in annotations.namelist():
            continue
        start, end, lyrics = annotations.read(annotation).decode('utf-8-sig').splitlines()[0].split('\t', 2)
        first, last = round(float(start) * RATE), round(float(end) * RATE)
        if not lyrics.strip() or first < 0 or not 3 * RATE <= last - first <= 25 * RATE:
            continue
        vocal = f'JaCRC-recordings/{name}.wav'
        instrument = f'JaCRC-recordings/JaCRC-accompaniment-recordings/{name}-jh.wav'
        verify(row['artist'] and row['work'] and vocal in members and instrument in members, 'Incomplete pair')
        yield dict(pair=rank(name)[:16], singer=rank('singer', row['artist'])[:16], work=rank(row['work'])[:16],
                   first=first, last=last, annotation=annotation, vocal=vocal, instrument=instrument)


def paired_entries(pairs, members):
    singers, works = Counter(), set()
    for pair in sorted(pairs, key=lambda p: (members[p['vocal']][0].file_size, p['vocal'])):
        if pair['work'] in works or singers[pair['singer']] >= 2:
            continue
        singers[pair['singer']] += 1
        works.add(pair['work'])
        for kind in ('vocal', 'instrument'):
            path = pair[kind]
            entry, following = members[path]
            size = following.header_offset - entry.header_offset
            verify(entry.compress_type == 8 and entry.flag_bits == 0 and 0 < entry.file_size <= 40_000_000
                   and 0 < entry.compress_size < size <= 32_000_000
                   and 0 <= entry.header_offset < following.header_offset <= ZIP_SIZE, 'Invalid archive range')
            # Accompanist names are unavailable. Pool them conservatively.
            group = pair['singer'] if kind == 'vocal' else rank('unknown jinghu players')[:16]
            yield dict(pair, library='jingju', kind=kind, path=path, artist='voices:' + group,
                       url=f'{RECORD}/files/{ARCHIVE}/content', start=entry.header_offset, size=size,
                       expanded=entry.file_size, compressed=entry.compress_size, crc=entry.CRC)


def plan(directory):
    tail = fetch(directory / (ARCHIVE + '.suffix'), f'{RECORD}/files/{ARCHIVE}/content',
                 TAIL_SIZE, ZIP_SIZE - TAIL_SIZE)
    verify(sha(tail) == TAIL_SHA, 'Changed ZIP64 directory')
    with ZipFile(ZipSuffix(tail, ZIP_SIZE)) as archive:
        files = archive.infolist()
    members = {a.filename: (a, b) for a, b in zip(files, files[1:])}
    with (directory / INDEX).open(encoding='utf-8-sig') as index, ZipFile(directory / ANNOTATIONS) as annotations:
        entries = list(paired_entries(candidates(csv.DictReader(index, delimiter=';'), annotations, members), members))
    for number, (_, kind) in TAKES.items():
        path = number + '.wav'
        entries.append(dict(library='bigsoundbank', kind=kind, path=path, url=f'{BANK}/UPLOAD/bwf-en/{path}',
                            artist='keys:' + rank('Joseph SARDIN')[:16]))
    return entries


def labels(kind):
    if kind in ('vocal', 'instrument'):
        return {'cat:acapella': int(kind == 'vocal'), 'cat:vocal phrase': int(kind == 'vocal')}
    verify(kind in ('shush', 'blow', 'sigh'), 'Unknown recording')
    return {'cat:vocal shush': int(kind == 'shush')}


def phrase(raw, entry, target):
    import numpy as np
    import soundfile as sf

    info = sf.info(io.BytesIO(raw))
    first, last = entry['first'], entry['last']
    verify(info.format == 'WAV' and info.channels == 1 and info.samplerate in (44100, 48000)
           and 0 <= first < last <= info.duration * RATE and last - first <= SECONDS * RATE,
           'Missing or invalid phrase')
    # Resample before slicing so both microphones share the same sample clock.
    pcm = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1',
                                   '-f', 'wav', '-i', 'pipe:0', '-ar', str(RATE), '-f', 's16le', 'pipe:1'],
                                  input=raw, timeout=30)
    verify(abs(len(pcm) / 2 - info.duration * RATE) <= 1, 'Incomplete recording')
    pcm = pcm[first * 2:last * 2]
    samples = np.frombuffer(pcm, dtype='<i2')
    verify(np.mean((samples.astype(float) / 32768) ** 2) > 1e-8, 'Silent phrase')
    sf.write(target, samples, RATE, subtype='PCM_16', compression_level=0.3)
    return dict(seconds=len(samples) / RATE, cropped=True, sourceSeconds=info.duration, sourceSha256=sha(raw),
                sha256=sha(target.read_bytes()), pcmSha256=sha(pcm))


def collect(directory, entries):
    audio, cache = directory / 'audio', directory / 'cache'
    audio.mkdir(exist_ok=True)
    cache.mkdir(exist_ok=True)
    rows = []
    for entry in entries:
        key = rank('voices', entry['path'])[:20]
        target = audio / (key + '.flac')
        if entry['library'] == 'jingju':
            # Check the full member CRC but keep only the selected phrase.
            with tempfile.TemporaryDirectory(dir=directory) as tmp:
                part = fetch(Path(tmp) / 'member', entry['url'], entry['size'], entry['start'])
                raw = extract(part, entry)
            result = phrase(raw, entry, target)
        else:
            raw = fetch(cache / entry['path'], entry['url'], 1_500_000)
            result = encode(raw, entry, target)
        rows.append(dict(entry, id='voices:' + key, labels=labels(entry['kind']), **result))
        print(len(rows), 'recordings converted', flush=True)
    return rows


def check(rows, seen, allowed):
    for key in ('id', 'path', 'sourceSha256', 'pcmSha256'):
        verify(len({r[key] for r in rows}) == len(rows), 'Repeated ' + key)
    verify(not seen.intersection(r['pcmSha256'] for r in rows), 'Recording used in another set')
    pairs = defaultdict(list)
    for row in rows:
        truth = row['labels']
        verify(truth == labels(row['kind']) and truth.keys() <= allowed and all(type(v) is int for v in truth.values()),
               'Unexpected truth')
        verify(0 < row['seconds'] <= SECONDS, 'Invalid recording duration')
        if row['library'] == 'jingju':
            verify(row['kind'] in ('vocal', 'instrument') and row['cropped']
                   and row['seconds'] == (row['last'] - row['first']) / RATE
                   and 0 <= row['first'] < row['last'] <= row['sourceSeconds'] * RATE, 'Incorrect phrase')
            pairs[row['pair']].append(row)
        else:
            verify(row['library'] == 'bigsoundbank' and row['kind'] in ('blow', 'sigh', 'shush') and not row['cropped']
                   and abs(row['sourceSeconds'] - row['seconds']) <= 1 / RATE, 'Unexpected excerpt')
    for pair in pairs.values():
        verify(len(pair) == 2 and {r['kind'] for r in pair} == {'vocal', 'instrument'}
               and len({(r['annotation'], r['first'], r['last'], r['singer'], r['work']) for r in pair}) == 1
               and abs(pair[0]['sourceSeconds'] - pair[1]['sourceSeconds']) < .001, 'Unmatched phrase')


def verify_set(work, sources, rows):
    verify(digest(sources) == CREDITS and digest(rows) == RECORDS, 'Changed sources or recordings')
    seen = prior_pcm(work)
    for split in ('dev', 'test'):
        for other in work.glob(f'catalog-*/{split}.json'):
            if other.parent.name != 'catalog-voices':
                seen.update(r['pcmSha256'] for r in json.loads(other.read_text())['items'])
    check(rows, seen, {'cat:' + key for key in vocabulary(work)[0].values()})
    for row in rows:
        verify_audio(work / 'catalog-voices/audio' / (row['id'].split(':')[1] + '.flac'), row)
    return dict(coverage(rows), selectionSha256=PLAN, noticesSha256=CREDITS, testSha256=TEST,
                seconds=sum(r['seconds'] for r in rows), intact=sum(not r['cropped'] for r in rows),
                scope='Matched singing versus jinghu. Shushing versus mouth blowing and sighing. Correlated takes.')


def save(work, sources, rows):
    directory = work / 'catalog-voices'
    report = verify_set(work, sources, rows)
    write(directory / 'provenance.json', dict(report, sources=sources, items=rows))
    write(directory / 'coverage.json', report)
    (directory / 'README.md').write_text('# Vocal controls\n\n' + __doc__ + '''
See provenance.json for credits, licence links, recording paths and hashes.
JaCRC intervals are [first, last) at 44,100 Hz. BigSoundBank files are intact.
All are mono 16-bit FLAC. No pitch, tempo, gain or timbre edits were made.
Group vocal clips by singer. The unnamed jinghu accompanists share a single
conservative group. Use pair IDs to link the two sides of each performance.
''')
    write(directory / 'test.json', manifest(rows))


def prepare(work, download=False):
    directory = work / 'catalog-voices'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep audio and metadata outside the repository')
    if download and not (directory / 'test.json').exists():
        directory.mkdir(exist_ok=True)
        sources = notices(directory)
        entries = plan(directory)
        verify(digest(sources) == CREDITS and digest(entries) == PLAN, 'Changed credits or selection')
        save(work, sources, collect(directory, entries))
    saved = json.loads((directory / 'provenance.json').read_text())
    rows, sources = saved.pop('items'), saved.pop('sources')
    report = verify_set(work, sources, rows)
    verify(saved == report == json.loads((directory / 'coverage.json').read_text()), 'Changed report')
    verify(load(directory / 'test.json', TEST) == manifest(rows), 'Changed test manifest')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    print(json.dumps(prepare(**vars(parser.parse_args())), indent=2))
