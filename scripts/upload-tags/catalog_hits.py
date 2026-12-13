"""Independent upload checks for conga and clave on one matched kit.

    python scripts/upload-tags/catalog_hits.py WORK --download
    python scripts/upload-tags/catalog_hits.py WORK

Run after the other percussion controls. The second command verifies the
saved inputs and lossless outputs offline. Keep WORK outside Git. Use these
only for diagnosis, never training, calibration or selection.

Glen MacArthur recorded the AVL Drumkits samples. Buskman's Holiday uses
four SFZ keys for large and small Meinl congas played with either hand.
Keep velocity layers 1, 5 and 10 for each, all ten layers of Claves, and
three layers of the Jojo Mayer stick click for a close negative. Use the
original WAVs, with no MIDI rendering, gain, timing or envelope edits.
Only the conga and clave labels are judged. All 25 recordings count as
one artist group. No use of this library was found in the public training
scripts. The overlap checks cannot rule out private or upstream exposure.

CC BY-SA 3.0. Keep the original AVL licence PDF and author information
with the private data, including its exception for produced music. The
anonymous evaluation copies retain the licence. Publish aggregate results
only. Source and terms: https://www.bandshed.net/avldrumkits/
"""
import argparse
import io
import json
from pathlib import Path
import wave
from zipfile import ZipFile

from catalog_freesound import RATE, SECONDS, digest, load, prior_pcm, rank, sha, verify, verify_audio, vocabulary, write
from catalog_orchestra import coverage, extract, fetch, manifest
from catalog_percussion import TEST as PERCUSSION_TEST

SITE = 'https://www.bandshed.net/'
ARCHIVE = SITE + 'sounds/AVLDrumkits_SFZ/BUSKMANS_HOLIDAY_SFZ.zip'
NOTICE = SITE + 'pdf/AVL-Drumkits%20CC-BY-SA%20License.pdf'
CREDIT = dict(title="Buskman's Holiday, AVL Drumkits", author='Glen MacArthur', source=SITE + 'avldrumkits/',
              licence='https://creativecommons.org/licenses/by-sa/3.0/', notice=NOTICE, archive=ARCHIVE,
              changes='Whole mono WAVs, stripped of identifying metadata and losslessly encoded to FLAC.')
ZIP_SIZE, TAIL_SIZE = 21738818, 45000
NOTICE_SHA = 'baa7654dd723d79eb41fb548c3613a2674f01f4c4797784b017375db4d6f1f8c'
TAIL_SHA = 'aa38a1174488e58733c2e1081bb5752fe91af6c59870a8a13ea38a5b8a18235a'
MAP_SHA = '8757ca7875e71cede9998524a44a63d5e8a26e3ea9ff58f1384017660933d579'
PLAN = '777684eb5020deda84d40bb0cda0c60f8f827386eccffe981ab4d971c3c15d10'
ORIGINALS = 'f20a57d7fb7daaf3317cf50940dc2f9b4165c39f2f15747c81f3f47d1dfa7579'
RECORDS = '25129ea9456a44ceeeeed92ace81918002d26031d9a2b926206ee622f35c22fa'
TEST = '24dd1243197f04c32579505e35c3e93f544f6f0715a645db6cd4ee8850f64be8'
PREFIX = 'BUSKMANS_HOLIDAY_SFZ/'
KEYS = {
    41: 'Meinl-Conga-Large-LH', 43: 'Meinl-Conga-Large-RH',
    45: 'Meinl-Conga-Small-LH', 47: 'Meinl-Conga-Small-RH',
    48: 'Claves', 35: 'JojoMayer-StickClick',
}


def selections():
    credit = 'avl:' + rank(CREDIT['author'])[:16]
    for key, instrument in KEYS.items():
        for layer in (range(1, 11) if key == 48 else (1, 5, 10)):
            name = f'{key}-{instrument}-{layer}.wav'
            labels = {'cat:conga': int(key in (41, 43, 45, 47)), 'cat:clave': int(key == 48)}
            yield dict(path=PREFIX + name, key=key, layer=layer, labels=labels,
                       artist=credit, id='avl:' + rank(PREFIX, name)[:20])


def archive_plan(tail):
    """The published SFZ and central directory are both in the final 45 kB."""
    verify(sha(tail) == TAIL_SHA, 'Changed archive directory')
    with ZipFile(io.BytesIO(tail)) as archive:
        members = archive.infolist()
        mapping = archive.read(PREFIX + 'Buskmans_Holiday.sfz')
    verify(sha(mapping) == MAP_SHA, 'Changed instrument map')
    groups = mapping.decode().split('<group> ')[1:]
    by_key = {int(group.split()[0].split('=')[1]): group.splitlines() for group in groups}
    files = {m.filename: (m, n.header_offset - m.header_offset) for m, n in zip(members, members[1:])}
    plan = []
    for row in selections():
        name = row['path'][len(PREFIX):]
        verify(by_key[row['key']][row['layer']].endswith(' sample=' + name), 'Unexpected instrument assignment')
        m, size = files[row['path']]
        start = ZIP_SIZE - TAIL_SIZE + m.header_offset
        verify(m.compress_type == 8 and m.flag_bits == 0 and 0 < m.file_size < 300_000
               and 0 < m.compress_size < size <= 200_000 and 0 <= start < start + size <= ZIP_SIZE,
               'Invalid ZIP member')
        plan.append(dict(row, start=start, size=size, expanded=m.file_size, compressed=m.compress_size, crc=m.CRC))
    return plan


def inputs(directory, download):
    def get(name, url, size, start=None):
        path = directory / name
        return fetch(path, url, size, start) if download else path.read_bytes()

    verify(sha(get('AVL-Drumkits-Licence.pdf', NOTICE, 350_000)) == NOTICE_SHA, 'Changed licence or credits')
    entries = archive_plan(get('archive.suffix', ARCHIVE, TAIL_SIZE, ZIP_SIZE - TAIL_SIZE))
    verify(digest(entries) == PLAN, 'Changed selection')
    # Query one contiguous range per articulation, including intervening
    # velocity layers. Only the preselected entries are ever decoded.
    originals = []
    for key in KEYS:
        members = [r for r in entries if r['key'] == key]
        start = min(r['start'] for r in members)
        size = max(r['start'] + r['size'] for r in members) - start
        block = get(f'{key}.part', ARCHIVE, size, start)
        verify(len(block) == size, 'Incomplete byte range')
        for member in members:
            offset = member['start'] - start
            originals.append(extract(block[offset:offset + member['size']], member))
    verify(digest([sha(raw) for raw in originals]) == ORIGINALS, 'Changed original recordings')
    return entries, originals


def pcm(raw):
    with wave.open(io.BytesIO(raw)) as w:
        verify(w.getparams()[:3] == (1, 2, RATE) and 0 < w.getnframes() <= SECONDS * RATE,
               'Unexpected original WAV encoding or length')
        data = w.readframes(w.getnframes())
        verify(len(data) == 2 * w.getnframes(), 'Truncated recording')
    return data


def convert(data, path):
    import numpy as np
    import soundfile as sf
    samples = np.frombuffer(data, dtype='<i2')
    verify(np.mean((samples.astype(float) / 32768) ** 2) > 1e-8, 'Silent recording')
    sf.write(path, samples, RATE, subtype='PCM_16', compression_level=0.3)


def collect(directory, entries, originals, download):
    rows = []
    for entry, source in zip(entries, originals):
        path = directory / 'audio' / (entry['id'].split(':')[1] + '.flac')
        data = pcm(source)
        if download:
            convert(data, path)
        row = dict(entry, seconds=len(data) / (2 * RATE), cropped=False, sourceSha256=sha(source),
                   pcmSha256=sha(data), sha256=sha(path.read_bytes()))
        verify_audio(path, row)
        rows.append(row)
    return rows


def check(rows, seen, allowed):
    expected = list(selections())
    verify(len(rows) == len(expected), 'Incomplete selection')
    for key in ('id', 'path', 'sourceSha256', 'pcmSha256'):
        verify(len({r[key] for r in rows}) == len(rows), 'Repeated ' + key)
    verify(not seen.intersection(r['pcmSha256'] for r in rows), 'Recording used in another set')
    for row, ref in zip(rows, expected):
        verify(all(row[key] == value for key, value in ref.items()) and row['labels'].keys() <= allowed
               and all(type(v) is int for v in row['labels'].values()), 'Changed source or labels')
        verify(0 < row['seconds'] <= SECONDS and row['cropped'] is False, 'Expected an intact recording')


def prepare(work, download=False):
    directory = work / 'catalog-hits'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep audio and credits outside the repository')
    if download:
        (directory / 'audio').mkdir(parents=True, exist_ok=True)
    entries, originals = inputs(directory, download)
    rows = collect(directory, entries, originals, download)
    verify(digest(rows) == RECORDS, 'Changed recording or assignment')
    seen = prior_pcm(work)
    previous = load(work / 'catalog-percussion/test.json', PERCUSSION_TEST)
    seen.update(r['pcmSha256'] for r in previous['items'])
    for split in ('dev.json', 'test.json'):
        for path in work.glob('catalog-*/' + split):
            if path.parent != directory:
                seen.update(r['pcmSha256'] for r in json.loads(path.read_text())['items'])
    check(rows, seen, {'cat:' + key for key in vocabulary(work)[0].values()})
    report = dict(coverage(rows), selectionSha256=PLAN, originalsSha256=ORIGINALS, noticeSha256=NOTICE_SHA,
                  testSha256=TEST, seconds=sum(r['seconds'] for r in rows), intact=len(rows),
                  scope='Isolated congas, claves and stick clicks from a single kit. Test only.')
    data = dict(report, sources=CREDIT, items=rows)
    if download:
        write(directory / 'provenance.json', data)
        write(directory / 'coverage.json', report)
        (directory / 'README.md').write_text('# Matched hand percussion controls\n\n' + __doc__ + '''
Credit Glen MacArthur, AVL Drumkits, Buskman's Holiday. The complete
author notice is in AVL-Drumkits-Licence.pdf. The unchanged audio is
encoded as mono 44.1 kHz 16-bit FLAC. See provenance.json for the
source, exact member names, checksums and licence links.
''')
        write(directory / 'test.json', manifest(rows))
    verify(json.loads((directory / 'provenance.json').read_text()) == data
           and json.loads((directory / 'coverage.json').read_text()) == report, 'Changed report')
    verify(load(directory / 'test.json', TEST) == manifest(rows), 'Changed test manifest')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    print(json.dumps(prepare(**vars(parser.parse_args())), indent=2))
