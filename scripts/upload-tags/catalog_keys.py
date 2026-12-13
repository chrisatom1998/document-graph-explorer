"""Build a test-only comparison of recorded metallic notes and alert sounds.

    python scripts/upload-tags/catalog_keys.py WORK --download
    python scripts/upload-tags/catalog_keys.py WORK

Use after catalog.mjs and transfer.py. Keep WORK outside Git. Rebuilding
uses curl, FFmpeg 7.1.5, NumPy and soundfile 0.14.0 with libsndfile 1.2.2.
The second command checks the manifest and audio offline. Share aggregates
only. Never train or select on this panel.

Match steelpan to a separate kalimba by the original SFZ keyboard centres
for C, D, E, G and A in two octaves. Take the middle steelpan velocity
layer and just the unnumbered take. Jeff Learman recorded his Trinidadian
steelpan in September 2021. Simone Piervergili sampled a Moozica kalimba
with a phone. Neither instrument is rendered from MIDI. Pitch centres
match nominally. The recording devices and note lengths differ.

Joseph Sardin's BigSoundBank recordings supply two further comparisons.
Four stick strikes and one rubbed Tibetan singing bowl recording contrast
with four mallet strikes on a hanging gong. The two longest bowls use the
first 30 seconds. Two gas-powered air horn clips contrast with the sounds
of an electric 12V buzzer and a walkie-talkie buzzer. Omit bicycle and
vehicle horns with an uncertain mechanism. Use the lossless BWF downloads.

No direct use of these three sources was identified in public training
scripts. Private training exposure is unknown. Multiple notes or attacks
from the same performer are correlated. The kalimba and steelpan each
come from one instrument, and the air horn has just two positive clips.
"""
import argparse
import json
from pathlib import Path
import re
from urllib.parse import quote

from catalog_freesound import (RATE, SECONDS, digest, load, prior_pcm, rank, sha,
                               verify, verify_audio, vocabulary, write)
from catalog_orchestra import CC0, coverage, encode, fetch, manifest

LICENCE = 'https://creativecommons.org/publicdomain/zero/1.0/'
INSTRUMENTS = {
    'steel drum': (
        'jlearman/jSteelDrum1', '8f37bc7472d89ce3f7ca53265794466ab0cbf23e', 'Jeff Learman',
        'jSteelDrum-flac-sfz/_jSteelDrum-flac.sfz',
        'aa392bbafc670ba32a9cdc3c6f8cf52cb7b71d6153d8ba7533f4a15521de9caf',
        '2cda5e8a4dda9e473ee71cc7903a84846112c08d7db47645e53c077c51f8ff49',
        'fc65e8c33bf818af7d07d6242a437f5de4b4700472ef2dc7b0bb22c097ce874f'),
    'kalimba': (
        'NeoSoundFonts/SimonePiervergili-Kalimba', '391879f1253463266e0fb58abc7b3134d5e71a3a',
        'Simone Piervergili', 'Moozica Kalimba.sfz', CC0,
        '7301620e3dbd64377720d9436aca47ede16a0ac59958c936bfbbbcbd3fad884b',
        'b31abcb7fe3cfc272ddfbcd8189755bf94fe98154a8fc75a8cc4c62a30a25b55'),
}
BANK = 'https://bigsoundbank.com'
AUTHOR = 'Joseph SARDIN'
RECORDINGS = {
    'singing bowl': ('tibetan-bowl-singing-s1109', 'tibetan-bowl-struck-s1110', 'tibetan-bowl-struck-2-s2553',
                     'tibetan-bowl-struck-3-s2554', 'tibetan-bowl-struck-4-s2555'),
    'gong': ('gong-sweet-s1482', 'gong-strong-1-s1483', 'gong-strong-2-s1484', 'gong-very-strong-s1485'),
    'air horn': ('gas-fog-horn-1-s1048', 'gas-fog-horn-2-s1049'),
    'buzzer': ('buzzer-1-s1583', 'buzzer-4-s1586', 'low-frequency-continuous-buzzer-s0593',
               'high-frequency-continuous-buzzer-s0594'),
}
DESCRIPTIONS = {'singing bowl': 'tibetan bowl', 'gong': 'hanging gong', 'air horn': 'gas fog horn',
                'buzzer': 'buzzer'}
PLAN = '84fc9a05ffe6f9e4cf0fede53f4e115cbe86de99e3c1b93db18f400fe34dee51'
CREDITS = '872a7621c52534ebef4892c3a6849c7ef942c11f97ca2d4087e9954e19a19815'
ORIGINALS = '531c87e4467682b99254a819ecb045a29353fb942a605f5656ce8d297d5bd80d'
RECORDS = '802709a2aec8f4ef481594db8ab5f9027bf86365f8bca36a6d310dc51d2ddbdf'
TEST = 'f6a54d0f1c0e98819bd59557150fab15ec33f514301df819b809a64f36c37e20'


def labels(kind):
    if kind in INSTRUMENTS:
        tags = INSTRUMENTS
    elif kind in ('singing bowl', 'gong'):
        tags = ('singing bowl', 'gong')
    else:
        verify(kind in ('air horn', 'buzzer'), 'Unexpected sound')
        tags = ('air horn',)
    return {'cat:' + name: int(name == kind) for name in tags}


def raw_url(kind, path):
    repo, revision = INSTRUMENTS[kind][:2]
    return f'https://raw.githubusercontent.com/{repo}/{revision}/{quote(path)}'


def selections():
    for octave in (4, 5):
        for note, offset in zip('CDEGA', (0, 2, 4, 7, 9)):
            midi = 12 * (octave + 1) + offset
            # The kalimba filenames use C3 for MIDI 60. The steelpan uses C4.
            yield 'steel drum', f'jSteelDrum-flac-sfz/SteelDrum_{midi:03d}__{note}{octave}_3.flac', midi
            yield 'kalimba', f'samples/{note}{octave - 1}.wav', midi
    for kind, pages in RECORDINGS.items():
        for page in pages:
            yield kind, page + '.html', None


def plan():
    entries = []
    for kind, path, midi in selections():
        if kind in INSTRUMENTS:
            artist = INSTRUMENTS[kind][2]
            url = raw_url(kind, path)
        else:
            artist = AUTHOR
            code = path[-9:-5]
            url = f'{BANK}/UPLOAD/bwf-en/{code}.wav'
        entries.append(dict(library=kind, path=path, midi=midi, url=url, labels=labels(kind),
                            artist='keys:' + rank(artist)[:16], id='keys:' + rank(kind, path)[:20]))
    return entries


def credit(entry, page, *, author=AUTHOR, expected=None):
    kind, path = entry['library'], entry['path']
    description = re.search(r"""<meta name='description' content="([^"]+)">""", page)
    length = re.search(r'<strong>Length</strong>: 00:(\d\d)<br>', page)
    byline = ('>' + AUTHOR + '</a>' if author == AUTHOR else '<strong>Author</strong>: ' + author)
    verify('CC0 (public domain)' in page and byline + '<br><strong>Sound number' in page,
           'Unexpected licence or creator')
    verify(description and (expected or DESCRIPTIONS[kind]) in description[1].lower() and length
           and '"contentUrl":"' + entry['url'] + '"' in page, 'Unexpected recording')
    return dict(url=BANK + '/' + path, description=description[1], listedSeconds=int(length[1]))


def notices(directory, entries):
    sources = {}
    for kind, (repo, revision, author, sfz, licence, readme, mapping) in INSTRUMENTS.items():
        for name, checksum in [('LICENSE', licence), ('README.md', readme), (sfz, mapping)]:
            body = fetch(directory / (kind + '.' + Path(name).name), raw_url(kind, name), 100_000)
            verify(sha(body) == checksum, 'Changed licence, credits or pitch mapping')
        sources[kind] = dict(author=author, url=f'https://github.com/{repo}/tree/{revision}',
                             licence=LICENCE, licenceSha256=licence, creditsSha256=readme, mappingSha256=mapping)
    pages = {}
    for entry in entries:
        if entry['library'] in RECORDINGS:
            path = entry['path']
            page = fetch(directory / path, BANK + '/' + path, 600_000)
            pages[path] = credit(entry, page.decode())
    sources['bank'] = dict(author=AUTHOR, licence=LICENCE, url=BANK + '/licenses.html', pages=pages)
    return sources


def recordings(directory, entries):
    cache = directory / 'cache'
    cache.mkdir(exist_ok=True)
    paths = [cache / (entry['id'].split(':')[1] + '.source' if entry['library'] in INSTRUMENTS
                      else Path(entry['url']).name) for entry in entries]
    hashes = [sha(fetch(path, entry['url'], 5_000_000)) for entry, path in zip(entries, paths)]
    return paths, digest(hashes)


def collect(directory, entries, sources, *, expected=ORIGINALS, extra_pages=None):
    audio = directory / 'audio'
    audio.mkdir(exist_ok=True)
    paths, originals = recordings(directory, entries)
    verify(originals == expected, 'Changed originals')
    pages = sources['bank']['pages'] | (extra_pages or {})
    rows = []
    for entry, source in zip(entries, paths):
        target = audio / (entry['id'].split(':')[1] + '.flac')
        page = pages.get(entry['path'])
        excerpt = SECONDS if page and page['listedSeconds'] > SECONDS else None
        rates = (page['rate'],) if page and 'rate' in page else None
        encoded = encode(source.read_bytes(), entry, target, excerpt=excerpt, source_rates=rates)
        if page:
            verify(abs(encoded['sourceSeconds'] - page['listedSeconds']) <= 1, 'Unexpected BWF duration')
        rows.append(dict(entry, **encoded))
    return rows


def check(rows, seen, allowed):
    entries = plan()
    verify(digest(entries) == PLAN, 'Changed sample selection')
    check_controls(rows, seen, allowed, entries, 'singing bowl')


def check_controls(rows, seen, allowed, entries, cropped_library):
    verify(len(rows) == len(entries), 'Changed sample selection')
    for key in ('id', 'url', 'sourceSha256', 'pcmSha256'):
        verify(len({row[key] for row in rows}) == len(rows), 'Repeated ' + key)
    verify(not seen.intersection(r['pcmSha256'] for r in rows), 'Recording used in another set')
    for row, entry in zip(rows, entries):
        verify(all(row[key] == value for key, value in entry.items()) and row['labels'].keys() <= allowed
               and all(type(v) is int for v in row['labels'].values()), 'Changed source or labels')
        verify(0 < row['seconds'] <= SECONDS and abs(row['seconds'] - min(SECONDS, row['sourceSeconds'])) <= 1 / RATE
               and row['cropped'] == (row['sourceSeconds'] > SECONDS)
               and (not row['cropped'] or row['library'] == cropped_library), 'Unexpected excerpt')


def verify_set(work, sources, rows):
    verify(digest(sources) == CREDITS and digest(rows) == RECORDS, 'Changed sources or recordings')
    seen = prior_pcm(work)
    for name in ('freesound', 'extra', 'synthetic', 'orchestra', 'rare', 'short', 'percussion',
                 'strings', 'winds', 'voices', 'melodies'):
        for split in ('dev', 'test'):
            path = work / ('catalog-' + name) / (split + '.json')
            if path.is_file():
                seen.update(r['pcmSha256'] for r in json.loads(path.read_text())['items'])
    check(rows, seen, {'cat:' + key for key in vocabulary(work)[0].values()})
    for row in rows:
        verify_audio(work / 'catalog-keys/audio' / (row['id'].split(':')[1] + '.flac'), row)
    return dict(coverage(rows), selectionSha256=PLAN, noticesSha256=CREDITS, originalsSha256=ORIGINALS,
                testSha256=TEST, seconds=sum(r['seconds'] for r in rows), intact=sum(not r['cropped'] for r in rows),
                scope='Three acoustic comparisons. Repeated instruments and performers. Two air horn positives.')


def prepare(work, download=False):
    directory = work / 'catalog-keys'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep audio and credits outside the repository')
    if download and not (directory / 'test.json').exists():
        directory.mkdir(exist_ok=True)
        entries = plan()
        verify(digest(entries) == PLAN, 'Changed sample selection')
        sources = notices(directory, entries)
        verify(digest(sources) == CREDITS, 'Changed licences or credits')
        rows = collect(directory, entries, sources)
        report = verify_set(work, sources, rows)
        write(directory / 'provenance.json', dict(report, items=rows, sources=sources))
        write(directory / 'coverage.json', report)
        (directory / 'README.md').write_text('# Acoustic notes and signals\n\n' + __doc__ + """
See provenance.json for the CC0 notices, credits, recording URLs, reference
mappings, checksums and excerpts. Files use mono 44,100 Hz 16-bit FLAC.
Each item judges only its explicitly marked labels. Other tags are unknown.
""")
        write(directory / 'test.json', manifest(rows))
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
