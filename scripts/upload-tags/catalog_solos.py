"""Prepare additional named instrument performances for a test-only comparison.

    python scripts/upload-tags/catalog_solos.py WORK --download
    python scripts/upload-tags/catalog_solos.py WORK

Run after catalog_strings.py and the other catalog tests. The second command
verifies the saved pages, recordings and results without network access.
Keep WORK outside Git. Use the same FFmpeg and libsndfile as catalog_keys.py.
No training, calibration or selection. Share only aggregate scores.

Compare mandolin and pedal steel with other plucked instruments. The sitar
illustration and E9 sound demo have no guarantee of isolation. They supply
only positive labels. The steel tuning and pedal technique recordings and
Will Taylor's performance on mandolins give explicit contrasts. Compare Kat
Walsh's bassoon technique examples with a separate solo oboe performance.
Compare Evert Van Eynde's solo marimba with two vibraphone demonstrations
and tapped and bowed sounds of Richard A. Waters' Standard Waterphone.

Take the first 30 seconds of the mandolins and each waterphone, and a
20-second interior excerpt from each of two Wikimedia 240p video renditions.
Omit unverified backing parts, reed-only examples and anonymous mixes.
Credit the Audio/Video creators under the terms on the individual file pages.
CC BY-SA adaptations stay private under their respective share-alike licences.
Repeated recordings from the same creator stay together. Each target has
one positive source group. These contrasts cannot measure general accuracy
or establish independence from private or upstream training data.
"""
import argparse
import html
import io
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import quote

from catalog_extra import inspect_page, verify_preview
from catalog_freesound import RATE, SECONDS, artist, digest, load, protected, rank, sha, verify, verify_audio, vocabulary, write
from catalog_orchestra import coverage, fetch, manifest
from catalog_strings import RECORDS as STRINGS_RECORDS
from catalog_strings import previous

# File-level licences. Page footers and Wikimedia's structured-data licence
# do not grant permission to the recording.
CC = 'https://creativecommons.org/'
LICENCES = {
    'CC BY-SA 3.0': CC + 'licenses/by-sa/3.0/', 'CC BY-SA 4.0': CC + 'licenses/by-sa/4.0/',
    'CC BY 3.0': CC + 'licenses/by/3.0/', 'CC BY 4.0': CC + 'licenses/by/4.0/',
    'CC0': CC + 'publicdomain/zero/1.0/',
}
AUTHOR = {
    'bassoon': ('Studio Gmaxwell. Performance by Kat Walsh', 'CC BY-SA 3.0'),
    'oboe': ('Aaron Hill Oboe / Franz Wilhelm Ferling (1796–1874)', 'CC BY 3.0'),
    'steel guitar': ('Eagledj', 'CC0'), 'mandolin': ('Will Taylor', 'public domain'),
    'sitar': ('Sanath311', 'CC BY-SA 3.0'), 'marimba': ('Evert Van Eynde', 'CC BY 3.0'),
    'vibraphone': ('Why? I Ask', 'CC BY-SA 4.0'), 'waterphone': ('mantrasonica', 'CC BY 4.0'),
}
# Instrument, Wikimedia file path, evidence required on the recording page.
WIKI = (
    ('mandolin', '4/46/Oh_Little_Town_of_Bethlehem_mandolin_version.ogg', 'played by mandolins'),
    ('sitar', '2/2f/Sitar_clipping.ogg', 'Sitar is an Indian Classical music instrument'),
    ('steel guitar', '6/60/E9_Pedal_Steel_Guitar_Tuning,_strings_1–10.ogg', 'Guitar Tuning, strings 1–10'),
    ('steel guitar', '3/37/E9_Pedal_steel_guitar,_demonstrating_use_of_pedals_without_using_the_bar.ogg',
     'demonstrating use of pedals without using the bar'),
    ('steel guitar', 'a/a6/Pedal_Steel_demo_of_E9_sound.ogg', 'demonstrates the sound of an E9 neck'),
    ('bassoon', 'd/df/Bassoon-technical-range.ogg', 'playing range of the bassoon'),
    ('bassoon', 'e/e3/Bassoon-technical-bflatoctaves.ogg', 'tone variation of the bassoon across octaves'),
    ('bassoon', 'f/f9/Bassoon-technical-chromatic.ogg', 'bassoon playing chromatically'),
    ('oboe', 'a/a0/Ferling_Oboe_Study_No_28_Aaron_Hill_video.webm', '48 Studies for Oboe, Op.31, No 28'),
    ('vibraphone', 'a/af/F_scale_on_vibraphone.oga', 'F major scale played on a Musser M-55 vibraphone'),
    ('vibraphone', '1/13/Vibraphone_mallet_dampening.ogg', 'The vibraphone is played with the motors off'),
    ('marimba', 'd/d1/Arp,_for_solo_marimba,_by_Evert_Van_Eynde.ogv', 'Arp, for solo marimba, by Evert Van Eynde'),
)
WATER = {
    '842360': ('waterphone_tapping_Jan172026', 'One minute of tapping sounds on the Waterphone.'),
    '842361': ('waterphone_bowed_Jan172026', 'A brief sampler of sounds from a Standard model Waterphone'),
}
EXCERPTS = {'mandolin': (0, 30), 'waterphone': (0, 30), 'oboe': (10, 30), 'marimba': (15, 35)}
PREFIX = {'marimba': 2_097_152, 'waterphone': 1_048_576}
PLAN = '2f9282246762f0410ad67160aba646877bd1262ecebaf42e44544a296eddeb77'
ORIGINALS = '7f25de74ca1aba44314e908102e8e39fbfd43ced81f99d2d42a8059c50b180d7'
RECORDS = '6686498dac613981efe7a0ac364ed765b66c03b6be1249b0fe3cf5841ccb7c1d'
TEST = '044de4ffe101e64786e40011f22937ed1a92d5f1e9a4d3f755aa0d01152b33ed'


def labels(kind, title):
    if kind == 'sitar' or (kind == 'steel guitar' and title == 'Pedal_Steel_demo_of_E9_sound.ogg'):
        tags = (kind,)
    elif kind in ('mandolin', 'steel guitar'):
        tags = ('mandolin', 'steel guitar', 'sitar')
    elif kind in ('oboe', 'bassoon'):
        tags = ('bassoon',)
    else:
        tags = ('waterphone', 'vibraphone', 'marimba')
        verify(kind in tags, 'Unexpected instrument')
    return {'cat:' + tag: int(kind == tag) for tag in tags}


def wiki_entry(kind, path, evidence):
    creator, terms = AUTHOR[kind]
    name = path.split('/')[-1]
    site = 'en.wikipedia.org' if kind == 'mandolin' else 'commons.wikimedia.org'
    page = f'https://{site}/wiki/File:' + quote(name, safe=',')
    url = 'https://upload.wikimedia.org/wikipedia/' + ('en/' if kind == 'mandolin' else 'commons/')
    video = kind in ('marimba', 'oboe')
    if video:
        url += 'transcoded/' + quote(path) + '/' + quote(name) + '.240p.vp9.webm'
    else:
        url += quote(path)
    return dict(title=name, kind=kind, author=creator, page=page, url=url, evidence=evidence,
                format='matroska' if video else 'ogg', terms=terms, licence=LICENCES.get(terms, page))


def wiki_notice(entry, page):
    """Check the description, uploader or performance credit, media link and recording licence."""
    body = html.unescape(page)
    text = ' '.join(re.sub(r'<[^>]+>', ' ', body).split())
    verify(entry['url'].removeprefix('https:') in body and entry['evidence'] in text
           and all(part in text for part in entry['author'].split('. ')), 'Wrong recording or credit')
    if entry['terms'] == 'public domain':
        verify('This work has been released into the public domain by its author, Will Taylor' in text
               and 'https://archive.org/details/OLittleTownOfBethlehemSample' in text,
               'Missing public domain grant')
        return
    names = re.findall(r'class="licensetpl_short"[^>]*>([^<]+)', body)
    links = re.findall(r'class="licensetpl_link"[^>]*>([^<]+)', body)
    verify(entry['terms'] in {n.strip() for n in names} and entry['licence'] in {
        u.replace('http://', 'https://').removesuffix('deed.en').rstrip('/') + '/' for u in links},
        'Missing Wikimedia recording licence')


def freemedia(number, page, used):
    user, terms = AUTHOR['waterphone']
    title, evidence = WATER[number]
    info = inspect_page(number, page, excerpt=True)
    verify('dropped' not in info and info['licence'] == LICENCES[terms], 'Unexpected Waterphone licence')
    verify_preview(number, info)
    link = f'/people/{user}/sounds/{number}/'
    account = info['account']
    verify(f'href="{link}"' in page and f'data-title="{title}"' in page and f'data-sound-id="{number}"' in page
           and f'data-user-id="{account}"' in page and evidence in page and 'Richard A. Waters' in page
           and info['sourceSeconds'] > SECONDS, 'Changed Waterphone credit or description')
    verify(protected(user) and artist(user) not in used['artist'] and number not in used['id']
           and account not in used['account'], 'Unprotected or previously used Freesound source')
    return dict(kind='waterphone', title=title, author=user, terms=terms, page='https://freesound.org' + link,
                evidence=evidence, format='mp3', soundId=number, url=info.pop('preview'), **info)


def exclusions(work):
    used = previous(work)
    strings = json.loads((work / 'catalog-strings/provenance.json').read_text())
    verify(digest([strings['sources'], strings['items']]) == STRINGS_RECORDS, 'Changed strings controls')
    for row in strings['items']:
        if 'soundId' in row:
            used['account'].add(row['account'])
            used['artist'].add(artist(row['username']))
            used['id'].add(row['soundId'])
    for split in ('dev', 'test'):
        for sibling in work.glob(f'catalog-*/{split}.json'):
            if sibling.parent.name != 'catalog-solos':
                used['pcmSha256'].update(r['pcmSha256'] for r in json.loads(sibling.read_text())['items'])
    return used


def source(path, url, download, size=350_000, prefix=False):
    verify(download or path.is_file(), 'Missing offline source')
    return fetch(path, url, size, 0 if prefix else None)


def plan(directory, used, download):
    entries = []
    for kind, path, evidence in WIKI:
        item = wiki_entry(kind, path, evidence)
        page = directory / 'pages' / (rank(item['page'])[:20] + '.html')
        wiki_notice(item, source(page, item['page'], download).decode())
        entries.append(item)
    for number in WATER:
        page = directory / 'pages' / (number + '.html')
        url = f"https://freesound.org/people/{AUTHOR['waterphone'][0]}/sounds/{number}/"
        entries.append(freemedia(number, source(page, url, download).decode(), used))
    for item in entries:
        author = item['author']
        group = 'freesound-user:' + artist(author) if 'soundId' in item else 'solos:' + rank(author)[:16]
        item.update(id='solos:' + rank(item['page'])[:20], artist=group, labels=labels(item['kind'], item['title']))
    return entries


def raw_audio(directory, item, download):
    cache = directory / 'cache' / item['id'].split(':')[1]
    prefix = PREFIX.get(item['kind'])
    return source(cache, item['url'], download, prefix or 2_500_000, bool(prefix))


def convert(raw, item, target):
    import numpy as np
    import soundfile as sf

    kind, fmt = item['kind'], item['format']
    excerpt = EXCERPTS.get(kind)
    if fmt == 'ogg':
        info = sf.info(io.BytesIO(raw))
        verify(info.format == 'OGG' and info.subtype == 'VORBIS' and info.samplerate in (RATE, 48000)
               and info.channels == 2 and 0 < info.duration < 60, 'Unexpected source recording')
    if excerpt:
        first, last = excerpt
        verify(0 <= first < last and last - first <= SECONDS, 'Invalid excerpt')
        # Allow for codec delay. Trim the decoded stream at exact sample
        # boundaries, without seeking in the truncated HTTP byte ranges.
        limit = ['-t', str(last + 1)]
    else:
        verify(fmt == 'ogg' and info.duration <= SECONDS, 'Unexpected complete recording')
        limit = []
    pcm = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1',
                                   '-f', fmt, '-i', 'pipe:0', '-map', '0:a:0', *limit,
                                   '-ac', '1', '-ar', str(RATE), '-f', 's16le', 'pipe:1'], input=raw, timeout=30)
    if excerpt:
        verify(len(pcm) >= 2 * RATE * last, 'Incomplete excerpt')
        pcm = pcm[2 * RATE * first:2 * RATE * last]
    else:
        verify(abs(len(pcm) / 2 - info.duration * RATE) <= 1, 'Incomplete recording')
        first, last = 0, len(pcm) / (2 * RATE)
    samples = np.frombuffer(pcm, dtype='<i2')
    verify(np.mean((samples.astype(float) / 32768) ** 2) > 1e-8, 'Silent recording')
    sf.write(target, samples, RATE, subtype='PCM_16', compression_level=0.3, format='FLAC')
    return dict(seconds=len(samples) / RATE, start=first, end=last, cropped=bool(excerpt), sourceBytes=len(raw),
                sourceSha256=sha(raw), sha256=sha(target.read_bytes()), pcmSha256=sha(pcm))


def audio_path(directory, item):
    return directory / 'audio' / (item['id'].split(':')[1] + '.flac')


def check(rows, entries, seen, allowed):
    verify(len(entries) == len(rows), 'Incomplete selection')
    for key in ('id', 'url', 'sourceSha256', 'pcmSha256'):
        verify(len({r[key] for r in rows}) == len(rows), 'Repeated ' + key)
    verify(not seen.intersection(r['pcmSha256'] for r in rows), 'Recording used in another set')
    for row, item in zip(rows, entries):
        verify(all(row[key] == value for key, value in item.items()) and row['labels'].keys() <= allowed
               and all(type(v) is int for v in row['labels'].values()), 'Changed assignment or reference')
        excerpt = EXCERPTS.get(item['kind'])
        verify(0 < row['seconds'] <= SECONDS and row['end'] - row['start'] == row['seconds']
               and row['cropped'] == bool(excerpt) and (row['start'], row['end']) == (excerpt or (0, row['seconds'])),
               'Changed excerpt')


def prepare(work, download=False):
    directory = work / 'catalog-solos'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep recordings and metadata outside the checkout')
    if download:
        for folder in ('pages', 'cache', 'audio'):
            (directory / folder).mkdir(parents=True, exist_ok=True)
    used = exclusions(work)
    entries = plan(directory, used, download)
    verify(digest(entries) == PLAN, 'Changed selection, source pages or credits')
    originals = [raw_audio(directory, item, download) for item in entries]
    hashes = [sha(raw) for raw in originals]
    verify(digest(hashes) == ORIGINALS, 'Changed original recordings')
    if download:
        rows = [dict(item, **convert(raw, item, audio_path(directory, item))) for item, raw in zip(entries, originals)]
    else:
        rows = json.loads((directory / 'provenance.json').read_text())['items']
    verify(digest(rows) == RECORDS and [r['sourceSha256'] for r in rows] == hashes, 'Changed recordings or notices')
    check(rows, entries, used['pcmSha256'], {'cat:' + name for name in vocabulary(work)[0].values()})
    for row in rows:
        verify_audio(audio_path(directory, row), row)
    report = dict(coverage(rows), selectionSha256=PLAN, originalsSha256=ORIGINALS, testSha256=TEST,
                  seconds=sum(r['seconds'] for r in rows), intact=sum(not r['cropped'] for r in rows),
                  scope='Additional instrument controls. One positive group per target. Test only.')
    data = dict(report, items=rows)
    if download:
        write(directory / 'provenance.json', data)
        write(directory / 'coverage.json', report)
        write(directory / 'test.json', manifest(rows))
        (directory / 'README.md').write_text('# Additional instruments\n\n' + __doc__ + '''
See each provenance.json item for name, artist, publisher, source URL
and recording licence. Cached pages include the publisher's original
description and credits. Byte ranges begin at zero. Intervals are [start,
end) in seconds after decoding to mono 44,100 Hz, saved as 16-bit FLAC.
No video, gain changes, tone edits, added silence or time stretching.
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
