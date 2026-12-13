"""Build separate test-only controls for saxophone and human whistling.

    python scripts/upload-tags/catalog_winds.py WORK --download
    python scripts/upload-tags/catalog_winds.py WORK

Run after catalog_orchestra.py, with the same environment. Keep WORK
outside Git. The second command verifies the outputs offline. Do not
share recordings or individual decisions. Never train on these examples.

The ten ChoraleBricks pieces overlap the oboe study, with new performances
on different parts. Alternate alto saxophone vs clarinet and baritone
saxophone vs bass clarinet in alphabetical order of piece, same part
within a pair. Retain the existing performer group and 30 s excerpt rule.

The public CC0 pitch imitation study by Belyk, Johnson and Kotz provides
paired sung and whistled trials. Sample one pair per performer, matching
the five-note melody across transpositions. Keep only the response window
5.5 to 11 s from both recordings. The initial stimulus can be audible.
Ignore participant information, pitch measurements and test scores.

No direct training use of either source was found in the public scripts.
Older training sources include other recordings of these instruments.
These narrow contrasts cannot establish performance in mixtures.
"""
import argparse
from collections import defaultdict
import io
import json
from pathlib import Path
import re
import struct
from tempfile import TemporaryDirectory
import wave
from zipfile import ZipFile

from catalog_freesound import digest, load, prior_pcm, rank, sha, verify, verify_audio, vocabulary, write
from catalog_orchestra import (ARCHIVE, CREDITS as ORCHESTRA_CREDITS, RECORD, TAIL_SHA, TEST as ORCHESTRA_TEST,
                               ZIP_SIZE, coverage, encode, extract, fetch, manifest)

SAX = {'02_as': 'alto saxophone', '02_cl': 'clarinet', '04_bs': 'baritone saxophone', '04_bcl': 'bass clarinet'}
REGISTER = (('02_as', '02_cl'), ('04_bs', '04_bcl'))
INSTRUMENTS = ('https://github.com/stefan-balke/choralebricks/blob/'
               '0fcfca993087c1497c3d0f1a2665b1ebe4e9c36f/choralebricks/constants.py')
IMITATION = 'https://zenodo.org/api/records/5001716'
PARTS = {'xaa': 1_047_527_424, 'xab': 1_047_527_424, 'xac': 1_047_527_424, 'xad': 130_147_191}
SUFFIX = 1_000_000
SUFFIX_SHA = 'b5bb5e143cad6a51ff28f08c1e7355834b51932e216f9ccc050f21bdc3613aa1'


def sources(work, directory):
    orchestra = json.loads((work / 'catalog-orchestra/provenance.json').read_text())['sources']
    verify(digest(orchestra) == ORCHESTRA_CREDITS, 'Changed ChoraleBricks credits')
    published = json.loads(fetch(directory / 'publisher.json', IMITATION, 100_000))
    meta = published['metadata']
    parts = {f['key']: f['size'] for f in published['files'] if f['key'] in PARTS}
    verify(meta['license']['id'] == 'cc-zero' and published['doi'] == '10.5061/dryad.504t7' and parts == PARTS,
           'Unexpected imitation release or licence')
    return dict(winds=dict(orchestra['winds'], instruments=INSTRUMENTS),
                imitation=dict(title=meta['title'], url='https://doi.org/' + published['doi'],
                               licence='https://creativecommons.org/publicdomain/zero/1.0/',
                               article='https://doi.org/10.1098/rsos.171544',
                               creators=[r['name'] for r in meta['creators']]))


def contour(notes):
    """Ignore transposition, preserve note order and intervals."""
    verify(len(notes) == 5 and all(re.fullmatch('[A-G][0-9](sharp)?', n) for n in notes), 'Invalid musical notes')
    pitches = [int(n[1]) * 12 + (0, 2, 4, 5, 7, 9, 11)['CDEFGAB'.index(n[0])] + n.endswith('sharp') for n in notes]
    return tuple(p - pitches[0] for p in pitches)


def sax_pairs(names):
    pieces = defaultdict(dict)
    for path in names:
        match = re.fullmatch(r'01_AudioAndAnnotations/([^/]+)/tracks/([^.]+)\.wav', path)
        if match and match[2] in SAX:
            pieces[match[1]][match[2]] = path
    verify(len(pieces) == 10 and all(set(p) == SAX.keys() for p in pieces.values()), 'Missing matched wind parts')
    for i, piece in enumerate(sorted(pieces)):
        for part in REGISTER[i % 2]:
            yield pieces[piece][part], SAX[part], 'orchestra:' + rank('winds')[:16]


def whistle_pairs(names):
    performances = defaultdict(lambda: defaultdict(dict))
    for path in names:
        match = re.fullmatch(r'data/subject_(s\d+)/(sing|whistle)_recordings/\1_trial\d+_([^/]+)\.wav', path)
        if match:
            performances[match[1]][match[2]][contour(match[3].split('_'))] = path
    verify(len(performances) == 34, 'Changed performer pool')
    for i, performer in enumerate(sorted(performances, key=lambda x: rank('winds-1', x))[:10]):
        songs = performances[performer]
        shared = sorted(songs['sing'].keys() & songs['whistle'].keys())
        verify(len(shared) >= 43, 'Missing matched melodies')
        melody = shared[(2 * i + 1) * len(shared) // 20]
        for mode in ('sing', 'whistle'):
            yield songs[mode][melody], mode, 'winds:' + rank('imitation', performer)[:16]


def ranges(tail, library):
    """Identify only original performances in two pinned central directories."""
    voices = library == 'imitation'
    verify(library in ('winds', 'imitation') and sha(tail) == (SUFFIX_SHA if voices else TAIL_SHA),
           'Changed archive directory')
    with ZipFile(io.BytesIO(tail)) as archive:
        files = archive.infolist()
    entries = {current.filename: (current, following.header_offset - current.header_offset)
               for current, following in zip(files, files[1:])}
    pairs = whistle_pairs if voices else sax_pairs
    parts = PARTS if voices else {ARCHIVE: ZIP_SIZE}
    for path, kind, artist in pairs(entries):
        member, size = entries[path]
        verify(member.compress_type == 8 and member.flag_bits == (8 if voices else 0)
               and 0 < member.file_size < 6_000_000 and 0 < member.compress_size < size < 5_000_000,
               'Invalid archive member')
        start = sum(parts.values()) - len(tail) + member.header_offset
        for part, length in parts.items():
            if start < length:
                verify(0 <= start and start + size <= length, 'Unexpected range boundary')
                base = IMITATION if voices else RECORD
                yield dict(library=library, kind=kind, artist=artist, path=path, start=start, size=size,
                           url=f'{base}/files/{part}/content', expanded=member.file_size, crc=member.CRC,
                           compressed=member.compress_size)
                break
            start -= length
        else:
            raise ValueError('Invalid archive offset')


def response(raw):
    """Use an identical response-only window for singing and whistling."""
    out = io.BytesIO()
    with wave.open(io.BytesIO(raw), 'rb') as src, wave.open(out, 'wb') as dst:
        rate = src.getframerate()
        verify(rate == 48000 and src.getnchannels() == 2 and src.getsampwidth() == 2
               and 11 * rate <= src.getnframes() < 12 * rate, 'Unexpected trial format')
        size = rate * 11 // 2
        src.setpos(size)
        samples = src.readframes(size)
        verify(len(samples) == 4 * size, 'Truncated response')
        dst.setparams(src.getparams())
        dst.writeframes(samples)
        duration = src.getnframes() / rate
    return out.getvalue(), duration


def labels(kind):
    if kind in SAX.values():
        return {'cat:saxophone': int(kind in ('alto saxophone', 'baritone saxophone'))}
    verify(kind in ('sing', 'whistle'), 'Unknown performance')
    return {'cat:whistle': int(kind == 'whistle')}


def convert(data, entry, audio):
    voices = entry['library'] == 'imitation'
    if voices:
        # The split archive uses ZIP data descriptors. Verify their
        # signatures and lengths before the bounded decompressor.
        verify(len(data) == entry['size'] and data[-16:] == struct.pack(
            '<4sIII', b'PK\x07\x08', entry['crc'], entry['compressed'], entry['expanded']), 'Bad ZIP descriptor')
        data = data[:-16]
    raw = extract(data, dict(entry, size=len(data)))
    if not voices:
        return encode(raw, entry, audio)
    wav, duration = response(raw)
    result = encode(wav, entry, audio)
    return dict(result, sourceSeconds=duration, sourceSha256=sha(raw), cropped=True, startSeconds=5.5)


def plan(work, directory):
    winds = (work / 'catalog-orchestra' / (ARCHIVE + '.suffix')).read_bytes()
    with TemporaryDirectory(dir=directory) as temp:
        trials = fetch(Path(temp) / 'xad.suffix', IMITATION + '/files/xad/content', SUFFIX, PARTS['xad'] - SUFFIX)
    return [*ranges(winds, 'winds'), *ranges(trials, 'imitation')]


def collect(directory, entries):
    audio = directory / 'audio'
    audio.mkdir(exist_ok=True)
    rows = []
    with TemporaryDirectory(dir=directory) as temp:
        path = Path(temp) / 'member'
        for entry in entries:
            key = rank(entry['library'], entry['path'])[:20]
            data = fetch(path, entry['url'], entry['size'], entry['start'])
            path.unlink()
            result = convert(data, entry, audio / (key + '.flac'))
            # Retain only an opaque digest of the source path.
            metadata = {k: v for k, v in entry.items() if k != 'path'}
            rows.append(dict(metadata, id='winds:' + key, labels=labels(entry['kind']), **result))
            if len(rows) % 10 == 0:
                print(len(rows), 'recordings converted', flush=True)
    return rows


PLAN = 'ced5a01310b65fbdd2f8b582cd836527ed920e9c915e49deeca035c60c6a7e5e'
CREDITS = '0f2d6eff1789c39f1657527ce4a0914612def86471e0fb002e748502a35cfca9'
RECORDS = '478e6c54d59bf56a5df43bec280a90507724055b9669792115dc8971bb31a6fd'
TEST = '88f6a7f7f7c0f48d3722c968d3b2039fc7dcc4108a51270f04d4abd4b5c983cd'


def check(rows, seen, allowed):
    for key in ('id', 'sourceSha256', 'pcmSha256'):
        verify(len({r[key] for r in rows}) == len(rows), 'Repeated ' + key)
    verify(not seen.intersection(r['pcmSha256'] for r in rows), 'Recording used in another set')
    for row in rows:
        truth = row['labels']
        verify((row['library'] == 'winds') == (row['kind'] in SAX.values())
               and truth.keys() <= allowed and truth == labels(row['kind'])
               and all(type(v) is int and v in (0, 1) for v in truth.values()), 'Unexpected truth')
        if row['library'] == 'imitation':
            verify(row['cropped'] and row['startSeconds'] == row['seconds'] == 5.5
                   and 11 <= row['sourceSeconds'] < 12, 'Unexpected response window')
        else:
            verify(row['library'] == 'winds' and row['artist'] == 'orchestra:' + rank('winds')[:16]
                   and 0 < row['seconds'] == min(30, row['sourceSeconds'])
                   and row['cropped'] == (row['sourceSeconds'] > 30), 'Unexpected ChoraleBricks excerpt')


def verify_set(work, credits, rows):
    verify(digest(credits) == CREDITS and digest(rows) == RECORDS, 'Changed credits or recordings')
    seen = prior_pcm(work)
    orchestra = load(work / 'catalog-orchestra/test.json', ORCHESTRA_TEST)['items']
    seen.update(r['pcmSha256'] for r in orchestra)
    for path in work.glob('catalog-*/*.json'):
        if path.stem in ('dev', 'test') and path.parent.name not in ('catalog-winds', 'catalog-orchestra'):
            seen.update(r['pcmSha256'] for r in json.loads(path.read_text())['items'])
    check(rows, seen, {'cat:' + key for key in vocabulary(work)[0].values()})
    for row in rows:
        key = row['id'].partition(':')[2]
        verify_audio(work / 'catalog-winds' / 'audio' / (key + '.flac'), row)
    return dict(coverage(rows), selectionSha256=PLAN, testSha256=TEST, noticesSha256=CREDITS,
                seconds=sum(r['seconds'] for r in rows), intact=sum(not r['cropped'] for r in rows),
                responseWindows=sum(r['library'] == 'imitation' for r in rows),
                scope='Same-part saxophone vs clarinet and matched whistled vs sung melodies only.')


def save(work, credits, rows):
    directory = work / 'catalog-winds'
    report = verify_set(work, credits, rows)
    write(directory / 'provenance.json', dict(report, sources=credits, items=rows))
    write(directory / 'coverage.json', report)
    write(directory / 'test.json', manifest(rows))


def prepare(work):
    directory = work / 'catalog-winds'
    directory.mkdir(exist_ok=True)
    credits = sources(work, directory)
    verify(digest(credits) == CREDITS, 'Changed sources or credits')
    entries = plan(work, directory)
    verify(digest(entries) == PLAN, 'Changed sample selection')
    save(work, credits, collect(directory, entries))


def verify_saved(work):
    directory = work / 'catalog-winds'
    data = json.loads((directory / 'provenance.json').read_text())
    rows, credits = data.pop('items'), data.pop('sources')
    report = verify_set(work, credits, rows)
    verify(data == report == json.loads((directory / 'coverage.json').read_text()), 'Changed report')
    verify(load(directory / 'test.json', TEST) == manifest(rows), 'Changed test manifest')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    args = parser.parse_args()
    verify(not (args.work / 'catalog-winds').resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep audio and metadata outside the repository')
    if args.download and not (args.work / 'catalog-winds/test.json').exists():
        prepare(args.work)
    print(json.dumps(verify_saved(args.work), indent=2))
