"""Prepare test-only controls for plucked strings and lamellophones.

    python scripts/upload-tags/catalog_strings.py WORK --download
    python scripts/upload-tags/catalog_strings.py WORK

Run after catalog_rare.py with the same WORK outside the checkout. Requires
curl, FFmpeg, PyArrow, NumPy and soundfile. The second command is offline.
The selection precedes inference. Keep recordings, labels and credits local.
Do not train, calibrate or select models on this diagnostic.

The CC0 SFZ samples come from one physical SX six-string banjo, a metal-string
medieval lyre and a Hungarian prime zither. Use the WAV and FLAC recordings
directly. The five lyre and zither notes share nominal pitches with banjo
notes. The ukuleles include single and double strums. The second comparison
uses acoustic thumb piano against mouth harp. Freesound packs describe
recordings of particular instruments, including a Nepalese murchunga and
a solid mahogany tenor ukulele. The publisher identifies the instrument.
A label of zero requires a different, identified instrument in the same
comparison. All other labels stay unknown.

The public staging scripts used other collections, including VCSL, VSCO 2
CE and Big Little Bass. These three SFZ collections did not appear in those
scripts. Freesound IDs and authors are screened as in catalog_rare.py.
Repeated instruments, recording sessions and performers are correlated.
Some comparisons also differ in duration, technique and encoding. These
controls cannot establish independence from private or upstream training.
"""
import argparse
import html
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import quote

from catalog_extra import inspect_page, verify_preview
from catalog_freesound import (RATE, SECONDS, artist, digest, protected, rank, read_pcm, sha, verify,
                               verify_audio, vocabulary, write)
from catalog_orchestra import CC0, coverage, fetch, manifest
from catalog_rare import RECORDS as RARE_RECORDS
from catalog_rare import exclusions, historical_uploaders, request

LICENCE = 'https://creativecommons.org/publicdomain/zero/1.0/'
FREESOUND = 'https://freesound.org/people'
LIBRARIES = {
    'banjo': ('ganjo', 'ccff5cd5cd3b513873a48994c07724d9d3c39e1c', 'README.md',
              'd62ac7d28ca7db3613902c4ba641133826dcfa0ec947a5347b2c5839fd3daf34'),
    'lyre': ('cithara-barbarica', 'a47c10dc4a26538a8a56d31d3436488138292ca2', 'readme.txt',
             '4077c34ae95e8ff99af3d32e786876e4ae68654ddb949f8a2c9578e5501a85b9'),
    'zither': ('hungarian_zither', '973d9445ba890661a4f4cd8e417d36134fb5f337', 'README.md',
               '3b901aa0c6c451d5a8c072afef60bfeb977f3a1883734c56f572a813814c168f'),
}
# Pack, uploader, instrument, selected recordings, representative recording
# and the creator's recording evidence. One additional jaw harp is a single.
PACKS = (
    (41200, 'FOSSarts', 'ukulele', (740509, 740510, 740511, 740513, 740515), 740515, 'Solid Mahogany Tenor Ukulele'),
    (40835, 'ssud_motion', 'ukulele', (732294, 732295, 732297, 732299, 732300), 732300, 'Tascam DR-40X'),
    (40839, 'ssud_motion', 'kalimba', (732334, 732335, 732336), 732336, 'Tascam DR-40X'),
    (40840, 'ssud_motion', 'kalimba', (732322, 732323, 732324, 732325), 732325, 'Tascam DR-40X'),
    (40833, 'ssud_motion', 'kalimba', (732283, 732285, 732291), 732291, 'Tascam DR-40X'),
    (37191, 'pbimal', 'jaw harp', tuple(range(666303, 666312)), 666311, 'as jaw harp'),
    (None, 'Wastefield', 'jaw harp', (692081,), 692081, 'Performed by Snegiriiri'),
)
PLAN = '6f997d1d41d95f4c06663bc6d733cce17bcfa76f770cb92848cfc7cd389a7ac2'
RECORDS = '8198068dd018336beec0adac0c3bab1b8ec8ad21177ad06a1b257f1486336798'
TEST = 'afeee7ed52ade1ef9904255b8eb159537f082fdccf2c9dd1b5fdb585612e15e3'


def labels(kind):
    if kind in LIBRARIES or kind == 'ukulele':
        pair = ('banjo', 'ukulele')
    else:
        pair = ('jaw harp', 'kalimba')
        verify(kind in pair, 'Unexpected instrument')
    return {'cat:' + key: int(key == kind) for key in pair}


def samples():
    for pitch in ['G3', 'A3', 'B3', 'D4', 'E4', 'F#4', 'G4', 'A4', 'B4', 'C#5']:
        yield 'banjo', f'Common/Banjo_Common - {pitch}.wav'
    for pitch in ['e4', 'gb4']:
        yield 'lyre', f'Samples/finger/cithara_{pitch}_finger_rr1.wav'
    for pitch in ['g4', 'a4', 'b4']:
        yield 'zither', f'Samples/mel/prime_zither_{pitch}_mel_rr1.flac'


def sample_url(kind, path):
    repo, revision, _, _ = LIBRARIES[kind]
    return f'https://raw.githubusercontent.com/sfzinstruments/{repo}/{revision}/{quote(path)}'


def library_notices(directory):
    notices = {}
    for kind, (repo, revision, readme, checksum) in LIBRARIES.items():
        name = 'LICENSE.md' if repo == 'ganjo' else 'LICENSE'
        licence = fetch(directory / (repo + '.' + name), sample_url(kind, name), 100_000)
        credits = fetch(directory / (repo + '.' + readme), sample_url(kind, readme), 100_000)
        verify(sha(licence) == CC0 and sha(credits) == checksum, 'Unexpected licence or credits')
        notices[kind] = dict(licence=LICENCE, credits=credits.decode(),
                             url=f'https://github.com/sfzinstruments/{repo}/tree/{revision}')
    return notices


def page(directory, name, url):
    path = directory / 'pages' / name
    if not path.is_file():
        path.write_text(request(url))
    return path.read_text()


def recording_evidence(text, user, number, expected):
    key = str(number)
    info = inspect_page(key, text)
    verify('dropped' not in info and info['licence'].replace('http://', 'https://') == LICENCE,
           'Missing CC0 evidence')
    verify_preview(key, info)
    desc = re.search(r'<div id="soundDescriptionSection">(.*?)</div>', text, re.S)
    verify(desc and f'data-sound-id="{key}"' in text and f'data-sound-page-url="https://freesound.org/s/{key}/"' in text
           and f'data-user-id="{info["account"]}"' in text and f'href="/people/{user}/sounds/{key}/"' in text,
           'Missing recording or creator')
    body = ' '.join(html.unescape(re.sub(r'<[^>]*>', ' ', desc[1])).split())
    verify(expected in body, 'Missing recording evidence')
    return info, body


def description(text, user, number, pack, kind, reference):
    """Read the licence on this clip, independently of the pack's other clips."""
    key = str(number)
    parts = text.split(f'data-sound-id="{key}"')
    verify(len(parts) == 2, 'Missing or repeated pack entry')
    section = parts[1].split('data-sound-id="', 1)[0]
    fields = dict(re.findall(r'data-([\w-]+)="([^"]+)"', section.split('>', 1)[0]))
    account = reference['account']
    prefix = f'https://cdn.freesound.org/previews/{number // 1000}/{key}_{account}'
    verify((pack is None or fields.get('username') == user) and fields.get('user-id') == account
           and fields.get('mp3') == prefix + '-lq.mp3' and f'href="/people/{user}/sounds/{key}/"' in section,
           'Mismatched author or recording')
    if pack is not None:
        verify(f'href="/people/{user}/packs/{pack}/"' in section and
               re.findall(r'title="License: ([^"]+)"', section) == ['Creative Commons 0'],
               'Missing per-recording pack or CC0 licence')
    else:
        verify(reference['preview'] == prefix + '-hq.mp3', 'Mismatched single')
    title = html.unescape(fields['title'])
    terms = ('murchungaa', 'vargan') if kind == 'jaw harp' else (kind,)
    verify(any(token in title.casefold() for token in terms), 'Unexpected instrument name')
    record = dict(soundId=key, account=account, username=user, title=title, sourceSeconds=float(fields['duration']),
                  kind=kind, artist='freesound-user:' + artist(user), protected=protected(user), licence=LICENCE,
                  url=f'{FREESOUND}/{user}/sounds/{key}/', preview=prefix + '-hq.mp3')
    verify_preview(key, record)
    return record


def references(directory):
    sources, entries = {}, []
    for pack, user, kind, numbers, number, expected in PACKS:
        url = f'{FREESOUND}/{user}/sounds/{number}/'
        proof = page(directory, f'{user}_{number}.html', url)
        reference, body = recording_evidence(proof, user, number, expected)
        source = str(pack or number)
        listing = f'{FREESOUND}/{user}/packs/{pack}/' if pack else url
        text = page(directory, f'pack-{user}-{pack}.html', listing) if pack else proof
        sources[source] = dict(url=listing, recording=url, evidence=body, licence=LICENCE, username=user)
        for n in numbers:
            record = description(text, user, n, pack, kind, reference)
            entries.append(dict(record, library=source))
    return sources, entries


def plan(directory):
    sources, entries = references(directory)
    sources.update(library_notices(directory))
    for kind, path in samples():
        entries.append(dict(library=kind, kind=kind, path=path, url=sample_url(kind, path),
                            artist='strings:' + rank(LIBRARIES[kind][0])[:16]))
    return sources, entries


def previous(work):
    used = exclusions(work)
    rows = json.loads((work / 'catalog-rare/provenance.json').read_text())['items']['test']
    verify(digest(rows) == RARE_RECORDS, 'Changed creator supplement')
    for row in rows:
        for key in used:
            used[key].add(row[key])
    return used


def check_sources(entries, used, history):
    users, latest = history
    for entry in entries:
        if 'soundId' not in entry:
            continue
        key, name = entry['soundId'], entry['username']
        verify_preview(key, entry)
        verify(key not in used['id'] and artist(name) not in used['artist'] and entry['account'] not in used['account'],
               'Reused Freesound recording, author or account')
        verify(entry['protected'] == protected(name) and
               (entry['protected'] or (int(key) > latest and artist(name) not in users)),
               'Possible historical training uploader')
        verify(0 < entry['sourceSeconds'] <= SECONDS, 'Invalid source duration')


def convert(source, target, entry):
    import numpy as np
    import soundfile as sf

    if 'preview' in entry:
        pcm, cropped = read_pcm(source)
        duration = entry['sourceSeconds']
    else:
        info = sf.info(source)
        verify(info.channels == 2 and info.samplerate == RATE and info.format in ('WAV', 'WAVEX', 'FLAC')
               and 0 < info.duration <= SECONDS, 'Unexpected source audio')
        duration, cropped = info.duration, False
        # The metal lyre is a WAVE_FORMAT_EXTENSIBLE file.
        fmt = 'flac' if info.format == 'FLAC' else 'wav'
        pcm = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1',
                                       '-f', fmt, '-i', str(source), '-map', '0:a:0', '-ac', '1', '-ar', str(RATE),
                                       '-f', 's16le', 'pipe:1'], timeout=30)
    samples = np.frombuffer(pcm, dtype='<i2')
    verify(not cropped and len(samples) and np.mean((samples.astype(float) / 32768) ** 2) > 1e-8,
           'Silent or cropped recording')
    sf.write(target, samples, RATE, subtype='PCM_16', compression_level=0.3)
    return dict(sourceSeconds=duration, seconds=len(samples) / RATE, cropped=False, sourceSha256=sha(source.read_bytes()),
                sha256=sha(target.read_bytes()), pcmSha256=sha(pcm))


def collect(directory, entries):
    rows = []
    for entry in entries:
        key = rank('catalog-strings', entry['url'])[:20]
        target = directory / 'audio' / (key + '.flac')
        source = directory / 'cache' / (key + '.source')
        fetch(source, entry.get('preview', entry['url']), 1_400_000 if 'preview' in entry else 5_000_000)
        result = convert(source, target, entry)
        rows.append(dict(entry, id='strings:' + key, labels=labels(entry['kind']), **result))
    return rows


def check(rows, known, allowed):
    for field in ('id', 'sourceSha256', 'pcmSha256'):
        verify(len({row[field] for row in rows}) == len(rows), 'Repeated ' + field)
    for row in rows:
        verify(row['pcmSha256'] not in known, 'Recording used in another set')
        verify(row['labels'] == labels(row['kind']) and row['labels'].keys() <= allowed
               and all(type(v) is int for v in row['labels'].values()), 'Changed truth')
        # MP3 previews can have a little encoder padding.
        tolerance = 0.08 if 'preview' in row else 1 / RATE
        verify(not row['cropped'] and 0 < row['seconds'] <= SECONDS
               and abs(row['sourceSeconds'] - row['seconds']) <= tolerance, 'Incomplete recording')


def prepare(work, download):
    directory = work / 'catalog-strings'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep audio and metadata outside the repository')
    used = previous(work)
    if download:
        for folder in ['pages', 'audio', 'cache']:
            (directory / folder).mkdir(parents=True, exist_ok=True)
        sources, entries = plan(directory)
        verify(digest([sources, entries]) == PLAN, 'Changed selection or evidence')
        check_sources(entries, used, historical_uploaders(work))
        rows = collect(directory, entries)
    else:
        data = json.loads((directory / 'provenance.json').read_text())
        sources, rows = data['sources'], data['items']
    verify(digest([sources, rows]) == RECORDS, 'Changed recordings or sources')
    allowed = {'cat:' + k for k in vocabulary(work)[0].values()}
    check(rows, used['pcmSha256'], allowed)
    for row in rows:
        verify_audio(directory / 'audio' / (row['id'].split(':')[1] + '.flac'), row)
    report = dict(coverage(rows), selectionSha256=PLAN, testSha256=TEST, seconds=sum(r['seconds'] for r in rows),
                  scope='Matched instrument comparisons. Repeated instruments, players and packs are correlated.')
    provenance = dict(report, sources=sources, items=rows)
    if download:
        write(directory / 'coverage.json', report)
        write(directory / 'provenance.json', provenance)
        write(directory / 'test.json', manifest(rows))
        (directory / 'README.md').write_text('# Plucked instrument controls\n\n' + __doc__ + '''
The local provenance.json includes publisher links, credits and CC0 notices.
Freesound pack listings provide per-item licences. The named example in each
pack documents the recording method or instrument. The complete public MP3
previews and raw SFZ samples were converted to mono 44.1 kHz PCM16 FLAC.
There are no excerpts, synthetic renders or gain adjustments.
''')
    raw = (directory / 'test.json').read_bytes()
    verify(sha(raw) == TEST and json.loads(raw) == manifest(rows), 'Changed test manifest')
    verify(json.loads((directory / 'coverage.json').read_text()) == report
           and json.loads((directory / 'provenance.json').read_text()) == provenance, 'Changed report')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    print(json.dumps(prepare(**vars(parser.parse_args())), indent=2))
