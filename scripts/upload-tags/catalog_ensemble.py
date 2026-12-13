"""Prepare and verify private, test-only vocal controls outside the checkout.

    python scripts/upload-tags/catalog_ensemble.py WORK --download
    python scripts/upload-tags/catalog_ensemble.py WORK

The second command verifies saved sources and outputs offline. Run after the
other catalog controls. Use the same FFmpeg and libsndfile as catalog_solos.
These source-labelled diagnostics must stay out of calibration, training and
model selection. They cannot establish independence from upstream training.

Compare isolated human beatboxing with mixed choir exercises and a song.
Use one ORTF room microphone per choir performance. Pool the MULTIVOX
performances because singers may recur. Credit each beatboxset1 contributor
and retain the share-alike licence on excerpts. The studio percussion study
forms one group. Its "Humming" technique was performed without voicing or
melody. This is a contrast for human humming, never a pitched example.

Only judge documented source types. The choir annotations do not establish
harmony throughout the exercises. The chanting and stylized humming examples
each represent a single work. Omitted labels are unknown. Report aggregate
scores only, with the source and licence details in private provenance.json.
"""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

from catalog_freesound import RATE, SECONDS, digest, load, prior_pcm, rank, sha, verify, verify_audio, vocabulary, write
from catalog_orchestra import coverage, extract, fetch, manifest
from catalog_solos import LICENCES, audio_path, wiki_notice
from catalog_voices import ZipSuffix

ZENODO = 'https://zenodo.org/api/records/'
ARCHIVE = 'https://archive.org/download/beatboxset1/'
ZIP_SIZE = 22_422_021_793
TAIL_SIZE = 196_608
TAIL_SHA = '18965e21bf9cd09090ee794043734fc55544083ed7f0a838d44a62975ce4bcc1'
INDEX_SHA = 'c227a9664259de6fa0571cbea7f662d5894c9e5c14da90bad1fcf68edcacf3fe'
PERFORMERS_SHA = 'dd1e8eb938b9a78c7fa286f67a4b7584001cc2759a107cdb95a88aa978541372'
PAPER = 'https://pubs.aip.org/asa/jasa/article/149/1/191/610401/Vocal-drum-sounds-in-human-beatboxing-An-acoustic'
PLAN = '0a38bfb0d303453a0d84932e7e69db7e9810c2842492fab5190d6d954931a669'
ORIGINALS = 'bd160db3eb465a0c66c067b11c333e1a467aa5814acb6a5cbe5ee2c5a9300495'
RECORDS = 'd08c7738e9d679a1f73503070ec0d15d7380334a1f6b89e61c2bcee15703eaa8'
TEST = '4347d1f671c8861d07169b6f7a1f1c09a86a42b6a86ab1d77d0f27fcb1511189'


def source(path, url, download, limit=350_000, start=None):
    verify(download or path.is_file(), 'Missing offline source')
    if url.startswith(ARCHIVE) and not path.is_file():
        # Internet Archive redirects to HTTPS storage hosts.
        data = subprocess.check_output(['curl', '-q', '-fsSL', '--proto', '=https', '--proto-redir', '=https',
                                        '--max-filesize', str(limit), '--max-time', '60', url])
        verify(len(data) == limit, 'Incomplete Internet Archive recording or metadata')
        path.write_bytes(data)
    return fetch(path, url, limit, start)


def zenodo(directory, number, download):
    raw = source(directory / f'zenodo-{number}.meta', ZENODO + number, download)
    record = json.loads(raw)
    meta = record['metadata']
    verify(record['doi'] == '10.5281/zenodo.' + number and meta['license']['id'] == 'cc-by-4.0',
           'Unexpected Zenodo release or licence')
    credit = dict(collection=meta['title'], author=[r['name'] for r in meta['creators']],
                  page='https://doi.org/' + record['doi'], terms='CC BY 4.0', licence=LICENCES['CC BY 4.0'])
    return credit, {r['key']: r for r in record['files']}


def beatbox_study(directory, download):
    credit, files = zenodo(directory, '4264747', download)
    sounds = [key for key in sorted(files) if key.endswith('_au.wav')]
    verify(len(sounds) == 12, 'Changed beatboxing study')
    for title in sounds:
        entry = files[title]
        yield dict(credit, library='study', title=title, url=ZENODO + '4264747/files/' + title + '/content',
                   size=entry['size'], publisherChecksum=entry['checksum'], paper=PAPER,
                   evidence='Solo human percussion study. Even the Humming technique uses no superimposed voicing.')


def choir_entries(index, members, url, credit):
    choir = [r for r in index if r['Condition'] == 'C1' and r['Singing_Group'] == 'Choir'
             and r['Vocal_Content'] == 'Mixed']
    for row in sorted(choir, key=lambda r: float(r['Duration']))[:4]:
        roles = row['Singer_Roles'].split(',')
        singers = roles.count('S')
        prefix = f"C1/{row['Path']}/audio_ORTF_L_"
        matches = [name for name in members if name.startswith(prefix) and name.endswith('.wav')]
        verify(len(matches) == 1 and len(roles) == 16 and singers >= 10 and set(roles) <= {'S', 'N'},
               'Missing room microphone or unexpected choir')
        path = matches[0]
        entry, following = members[path]
        size = following.header_offset - entry.header_offset
        verify(entry.compress_type == 8 and entry.flag_bits == 0 and 0 < entry.file_size <= 3_000_000
               and 0 < entry.compress_size < size <= 2_000_000
               and 0 <= entry.header_offset < following.header_offset <= ZIP_SIZE, 'Invalid archive range')
        yield dict(credit, library='choir', title=Path(path).name, path=path, url=url, singers=singers, size=size,
                   offset=entry.header_offset, expanded=entry.file_size, compressed=entry.compress_size,
                   crc=entry.CRC, song=row['Song'], evidence='Mixed choir singing a choral exercise or song. '
                   'Far-field ORTF left microphone. Harmony in every exercise is unverified.')


def multivox(directory, download):
    credit, files = zenodo(directory, '17058101', download)
    archive = files['C1.zip']
    verify(archive['size'] == ZIP_SIZE and archive['checksum'] == 'md5:2332b9d1e3c2bbb176e539417a80c21a',
           'Changed MULTIVOX archive')
    base = ZENODO + '17058101/files/'
    url = base + 'C1.zip/content'
    index = source(directory / 'metadata.csv', base + 'metadata.csv/content', download)
    tail = source(directory / 'C1.zip.tail', url, download, TAIL_SIZE, ZIP_SIZE - TAIL_SIZE)
    verify(sha(index) == INDEX_SHA and sha(tail) == TAIL_SHA, 'Changed MULTIVOX metadata')
    with ZipFile(ZipSuffix(tail, ZIP_SIZE)) as archive:
        entries = sorted(archive.infolist(), key=lambda entry: entry.header_offset)
    members = {a.filename: (a, b) for a, b in zip(entries, entries[1:])}
    yield from choir_entries(csv.DictReader(index.decode('utf-8-sig').splitlines()), members, url, credit)


def beatboxset(directory, download):
    raw = source(directory / 'metadata-beatboxset1.meta', 'https://archive.org/metadata/beatboxset1', download)
    record = json.loads(raw)
    meta = record['metadata']
    terms = 'CC BY-SA 3.0'
    verify(meta['creator'] == 'Dan Stowell' and meta['licenseurl'].replace('http:', 'https:') == LICENCES[terms]
           and 'beatboxing (vocal percussion)' in meta['description'], 'Changed beatboxset1 licence or description')
    files = {r['name']: r for r in record['files']}
    index = source(directory / 'beatboxset1.csv', ARCHIVE + 'beatboxset1.csv', download, 1311)
    verify(sha(index) == PERFORMERS_SHA, 'Changed performer credits')
    people = {r['Filename']: r for r in csv.DictReader(index.decode().splitlines())}
    for name, entry in sorted(files.items()):
        if not name.endswith('.mp3') or int(entry['size']) >= 720_000:
            continue
        original = entry['original']
        person = people[original]
        verify(entry['source'] == 'derivative' and files[original]['md5'] == person['md5sum']
               and person['Contributor'], 'Unmatched beatboxset1 performer')
        yield dict(library='beatboxset1', collection=meta['title'], author=meta['creator'], terms=terms,
                   page='https://archive.org/details/beatboxset1', licence=LICENCES[terms], title=name,
                   performer=person['Contributor'], original=original, size=int(entry['size']), url=ARCHIVE + name,
                   publisherChecksum='sha1:' + entry['sha1'], evidence='Contributor-recorded beatboxing. '
                   'No assumptions about other sounds in these performances.')


def chanting(directory, download):
    title = 'Monks_chanting,_Drepung_monastery,_Tibet.webm'
    filename = title.replace(',', '%2C')
    url = f'https://upload.wikimedia.org/wikipedia/commons/transcoded/b/b4/{filename}/{filename}.240p.vp9.webm'
    item = dict(library='chant', title=title, author='Maris Burbergs', terms='CC BY 3.0',
                page='https://commons.wikimedia.org/wiki/File:' + title, licence=LICENCES['CC BY 3.0'],
                evidence='Monks chanting, Drepung monastery, Tibet, 2013', url=url, size=1_712_692)
    wiki_notice(item, source(directory / 'chanting.html', item['page'], download).decode())
    return item


def humming(directory, download):
    page = 'https://opengameart.org/content/ghostly-humming'
    body = source(directory / 'ghost.html', page, download).decode()
    title = 'ghostly_humming.ogg'
    url = 'https://opengameart.org/sites/default/files/' + title
    verify(all(part in body for part in ('name="dcterms.title" content="Ghostly Humming"',
                                         'name="dcterms.creator" content="Nocturnal_Vanguard"',
                                         'AuraVoice', 'recorded in past projects', 'field_art_tags_tid=humming',
                                         "class='license-icon'><a href='http://creativecommons.org/publicdomain/zero/1.0/'",
                                         f'href="{url}"', f'download="{title}"')),
           'Changed recording, credit or CC0 notice')
    return dict(library='hum', title=title, author='Nocturnal_Vanguard (AuraVoice)', terms='CC0',
                page=page, licence=LICENCES['CC0'], url=url, size=1_388_243,
                evidence='Ghostly Humming. Voice artist recording tagged humming, with echo.')


def labels(library, title):
    if library == 'study':
        truth = {'cat:beatbox': 1, 'cat:choir': 0, 'cat:vocal chant': 0}
        # The paper specifically rules out voicing for these four examples.
        if title.startswith('Humming'):
            truth['cat:vocal hum'] = 0
        return truth
    if library == 'choir':
        return {'cat:choir': 1, 'cat:beatbox': 0}
    targets = {'beatboxset1': 'beatbox', 'chant': 'vocal chant', 'hum': 'vocal hum'}
    verify(library in targets, 'Unknown source')
    return {'cat:' + targets[library]: 1}


def plan(directory, download):
    pages = directory / 'pages'
    entries = [*beatbox_study(pages, download), *multivox(pages, download), *beatboxset(pages, download),
               chanting(pages, download), humming(pages, download)]
    for item in entries:
        library, title = item['library'], item['title']
        item.update(id='ensemble:' + rank(library, title)[:20], labels=labels(library, title),
                    artist='ensemble:' + rank(library, item.get('performer', ''))[:16])
    return entries


def raw_audio(directory, item, download):
    path = directory / 'cache' / item['title']
    if item['library'] == 'choir':
        if not path.is_file():
            with tempfile.TemporaryDirectory(dir=directory) as tmp:
                block = source(Path(tmp) / 'part', item['url'], download, item['size'], item['offset'])
                path.write_bytes(extract(block, item))
        verify(path.stat().st_size == item['expanded'], 'Invalid choir recording')
        data = path.read_bytes()
    else:
        data = source(path, item['url'], download, item['size'])
        verify(len(data) == item['size'], 'Incomplete recording')
    if 'publisherChecksum' in item:
        algorithm, checksum = item['publisherChecksum'].split(':')
        verify(hashlib.new(algorithm, data, usedforsecurity=False).hexdigest() == checksum, 'Wrong publisher checksum')
    return sha(data)


def convert(directory, item, original):
    import numpy as np
    import soundfile as sf

    path = directory / 'cache' / item['title']
    target = audio_path(directory, item)
    # Decode each complete source from a seekable file to honor MP3 encoder delay.
    # The Archive MP3s contain malformed ID3 comment frames. Verify the decoded PCM independently.
    level = 'fatal' if item['library'] == 'beatboxset1' else 'error'
    pcm = subprocess.check_output(['ffmpeg', '-nostdin', '-v', level, '-threads', '1', '-filter_threads', '1',
                                   '-i', str(path), '-map', '0:a:0', '-ac', '1', '-ar', str(RATE),
                                   '-f', 's16le', 'pipe:1'], timeout=30)
    duration = len(pcm) / (2 * RATE)
    verify(0 < duration < 70, 'Unexpected source duration')
    excerpt = pcm[:SECONDS * RATE * 2]
    samples = np.frombuffer(excerpt, dtype='<i2')
    verify(np.mean((samples.astype(float) / 32768) ** 2) > 1e-8, 'Silent recording')
    sf.write(target, samples, RATE, subtype='PCM_16', compression_level=0.3)
    return dict(item, seconds=len(samples) / RATE, cropped=duration > SECONDS, sourceSeconds=duration,
                sourceSha256=original, sha256=sha(target.read_bytes()), pcmSha256=sha(excerpt))


def check(rows, entries, seen, allowed):
    verify(len(entries) == len(rows), 'Incomplete selection')
    for key in ('id', 'title', 'sourceSha256', 'pcmSha256'):
        verify(len({r[key] for r in rows}) == len(rows), 'Repeated ' + key)
    verify(not seen.intersection(r['pcmSha256'] for r in rows), 'Recording used in another set')
    for row, item in zip(rows, entries):
        verify(all(row[key] == value for key, value in item.items()) and row['labels'].keys() <= allowed
               and all(type(v) is int for v in row['labels'].values()), 'Changed assignment or reference')
        verify(0 < row['seconds'] == min(SECONDS, row['sourceSeconds'])
               and row['cropped'] == (row['sourceSeconds'] > SECONDS)
               and (not row['cropped'] or row['library'] in ('chant', 'hum', 'beatboxset1')), 'Changed excerpt')


def prepare(work, download=False):
    directory = work / 'catalog-ensemble'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep recordings and metadata outside the checkout')
    if download:
        for folder in ('pages', 'cache', 'audio'):
            (directory / folder).mkdir(parents=True, exist_ok=True)
    entries = plan(directory, download)
    verify(digest(entries) == PLAN, 'Changed selection, source pages or credits')
    hashes = [raw_audio(directory, item, download) for item in entries]
    verify(digest(hashes) == ORIGINALS, 'Changed original recordings')
    if download:
        rows = [convert(directory, item, original) for item, original in zip(entries, hashes)]
    else:
        rows = json.loads((directory / 'provenance.json').read_text())['items']
    verify(digest(rows) == RECORDS and [r['sourceSha256'] for r in rows] == hashes, 'Changed recordings or notices')
    seen = prior_pcm(work)
    for split in ('dev', 'test'):
        for sibling in work.glob(f'catalog-*/{split}.json'):
            if sibling.parent != directory:
                seen.update(r['pcmSha256'] for r in json.loads(sibling.read_text())['items'])
    check(rows, entries, seen, {'cat:' + name for name in vocabulary(work)[0].values()})
    for row in rows:
        verify_audio(audio_path(directory, row), row)
    report = dict(coverage(rows), selectionSha256=PLAN, originalsSha256=ORIGINALS, testSha256=TEST,
                  seconds=sum(r['seconds'] for r in rows), intact=sum(not r['cropped'] for r in rows),
                  scope='Source-labelled vocal contrasts. One positive group each for choir, chant and hum. Test only.')
    data = dict(report, items=rows)
    if download:
        write(directory / 'provenance.json', data)
        write(directory / 'coverage.json', report)
        write(directory / 'test.json', manifest(rows))
        (directory / 'README.md').write_text('# Vocal controls\n\n' + __doc__ + '''
Each provenance.json item records its creator, file name, source page,
evidence and licence. The original publisher notices are cached in pages.
The chant uses the 240p VP9 rendition. Decode audio to mono 44,100 Hz
16-bit FLAC, keeping at most the first 30 seconds. No pitch or gain edits.
''')
    verify(json.loads((directory / 'provenance.json').read_text()) == data
           and json.loads((directory / 'coverage.json').read_text()) == report, 'Changed report')
    verify(load(directory / 'test.json', TEST) == manifest(rows), 'Changed test manifest')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    print(json.dumps(prepare(**vars(parser.parse_args())), indent=2))
