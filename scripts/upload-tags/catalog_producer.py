"""Build or verify a private, test-only set of producer recordings.

    python scripts/upload-tags/catalog_producer.py WORK --download
    python scripts/upload-tags/catalog_producer.py WORK

The second command runs offline. Use soundfile 0.14.0 with libsndfile 1.2.2
and NumPy. Keep downloads, excerpts, credits and individual results outside
Git. Retain each recording's attribution and licence on its excerpt, including
share-alike terms. Publish aggregate diagnostics only. No training or tuning.

Each artist is one group. The four comparisons are narrow.

* Gravity Sound's laser effects vs the same producer's other game cues.
  These include variations on two sounds. Omit the silent Laser 4.
* Chris Beckstrom's homemade modular drum grooves vs individual hits from
  his Volca Modular. Use the first four bars of 127 BPM loops. Instrument and
  length differ. The producer documents a kick, noise and cymbal circuitry.
  This tests a drum groove, independently of specific acoustic kit pieces.
* Mesostic's lead and pad stems at matching active times in each of two
  songs. The filenames differ from the credited second song title. Both
  descriptions identify the same song. A stepped pad or generic pad alone
  does not certify an atmospheric pad.
* Attosaur's live Korg Volca FM 2 (DX7 tubular bells and BASS 1 patches)
  vs Volca Keys (analog, paraphonic notes and Poly/Unison loop). This tests
  the synthesis method. Pitch, articulation, effects and timbre vary.
  Korg specifications for the hardware used in the recordings
  https://www.korg.com/us/products/dj/volca_fm2/specifications.php
  https://www.korg.com/us/products/dj/volca_keys/page_1.php

No source or author match was found in project training scripts. Upstream
pretraining exposure is unknown. Repeated artists are not independent.
"""
import argparse
import hashlib
import html
import io
import json
from pathlib import Path
import re
import time
from urllib.parse import quote, urlencode

from catalog_freesound import RATE, SECONDS, digest, load, prior_pcm, rank, sha, verify, verify_audio, vocabulary, write
from catalog_orchestra import coverage, manifest
from catalog_pedals import API, read
from catalog_solos import LICENCES, audio_path

GAME = 'Gravity Sound'
DRUMS = 'Chris Beckstrom'
LEAD = 'Mesostic'
FM = 'Attosaur'
TERMS = {GAME: 'CC BY 4.0', DRUMS: 'CC BY 4.0', LEAD: 'CC0', FM: 'CC BY-SA 4.0'}
LOOPS = 'beckstrom-modular-drum-loops-1'
HITS = 'beckstrom-volca-modular-drum-samples-1'
HIP_HOP = 'from "Friendly Evil Gangsta Synth Hip Hop" for remixing.ogg'
CREDITS = 'ff8ef696d565cae6065247aa04ed111ea9c0508c1dd4a268ce8760b493c0ba7a'
PLAN = '7bc9817690f8a98422038eb2e1e2ef082d4d0c081ba4883290bbf8932aa4a1cc'
RECORDS = '065f1b34007a86f4ac6db201a55edd841ce2fed386c08f9b04fb9131985a5b93'
TEST = 'b43bc74719e3e934395ead6cecee2caaf2611141d75abe9457e2871ed3b0a9ca'


def plan():
    rows = []

    def add(author, title, tag, value, evidence, start=0, frames=None):
        rows.append(dict(id='producer:' + rank(title)[:20], artist='producer:' + rank(author)[:16],
                         author=author, title=title, evidence=evidence, start=start, frames=frames,
                         labels={'cat:' + tag: value}))

    for cue in ('Laser 1', 'Laser 2', 'Laser 3', 'Laser 6', 'Laser 7', 'Laser 1 long', 'Laser 2 long',
                'Accept 2', 'Accept 3', 'Accept 4', 'Charging 1', 'Charging 2', 'Menu open 2', 'Low Health'):
        add(GAME, cue + ' (Gravity Sound).wav', 'laser', int(cue.startswith('Laser ')), cue)
    for number in (2, 7, 12, 14, 19, 24, 25, 27, 33):
        add(DRUMS, f'Beckstrom_modular_drums_127bpm[lofi analog loop]-{number}.wav',
            'drum loop', 1, 'drum loops', frames=round(16 * 60 * RATE / 127))
    for hit in ('Bd1-9.14', 'Bd1-9.15', 'Clap.10', 'Clap.18', 'CymbalHH1.8', 'Cymbal1-1.2',
                'SD.1', 'SD.2', 'SD.12', 'Tom.1', 'Tom.12'):
        add(DRUMS, f'Beckstrom_volca-modular-{hit}.wav', 'drum loop', 0, 'Korg Volca Modular')

    add(LEAD, 'Stem 1 ' + HIP_HOP, 'synth lead', 1, 'gliding lead', 146 * RATE, 8 * RATE)
    add(LEAD, 'Stem 4 ' + HIP_HOP, 'synth lead', 0, 'pad track', 146 * RATE, 8 * RATE)
    add(LEAD, 'Stem 4 from "Synth pop with 5 on the floor".ogg', 'synth lead', 1,
        'synth lead', 100 * RATE, 8 * RATE)
    add(LEAD, 'Stem 2 from "Synth pop with 9 on the floor".ogg', 'synth lead', 0,
        'stepped pad', 100 * RATE, 8 * RATE)

    add(FM, 'Korg Volca fm 2 - Demo using Yamaha DX7 presets.flac', 'fm synth', 1,
        'TUB BELLS', 76 * RATE, 8 * RATE)
    add(FM, 'Korg Volca Keys paraphonic behaviour.flac', 'fm synth', 0, 'overlapping notes')
    add(FM, 'Korg Volca fm 2 - Modulator Carrier LFO adjust Demo.flac', 'fm synth', 1,
        'BASS 1', 3 * RATE, 8 * RATE)
    add(FM, 'Korg Volca Keys - Loop demo with live effects.flac', 'fm synth', 0,
        'Unison', 5 * RATE, 8 * RATE)
    return rows


def commons_pages(folder, entries, download):
    names = [r['title'] for r in entries if r['author'] != DRUMS]
    params = dict(action='query', prop='imageinfo|revisions', iiprop='url|extmetadata|size|sha1|mime',
                  rvprop='content', rvslots='main', titles='|'.join('File:' + t for t in names), format='json')
    raw = read(folder / 'commons.json', API + '?' + urlencode(params), 400_000, download)
    pages = list(json.loads(raw)['query']['pages'].values())
    result = {p['title'].removeprefix('File:'): p for p in pages}
    verify(len(pages) == len(result) and result.keys() == set(names), 'Missing or duplicate Commons recording')
    return result


def plain(text):
    return ' '.join(html.unescape(re.sub('<[^>]*>', ' ', text)).split())


def commons_notice(page, row):
    title, author = row['title'], row['author']
    verify(page['title'] == 'File:' + title and len(page['imageinfo']) == 1, 'Unexpected recording')
    info = page['imageinfo'][0]
    meta = info['extmetadata']

    def field(key):
        return plain(meta[key]['value'])

    terms = TERMS[author]
    licence = field('LicenseUrl').replace('http://', 'https://').removesuffix('deed.en').rstrip('/') + '/'
    verify(field('Artist') == author and field('LicenseShortName') == terms and licence == LICENCES[terms],
           'Changed Commons attribution or licence')
    credit = field('Credit')
    if author == GAME:
        # This collection is a licensed upload with a documented original release.
        text = page['revisions'][0]['slots']['main']['*']
        source = 'https://drive.google.com/drive/u/0/folders/13bVEtdqLG8cwxCvZ1UEtRHWFwN3JbvQT'
        permission = 'https://web.archive.org/web/20191228085806/https://www.gravitysound.studio/free-music-sound-effects'
        verify(source in meta['Credit']['value'] and source in text and permission in text, 'Missing permission')
        credit = source + ' ' + permission
    else:
        verify(credit == 'Own work', 'Changed authorship')
    url = info['url'].partition('?')[0]
    verify(url.startswith('https://upload.wikimedia.org/wikipedia/commons/')
           and info['descriptionurl'].startswith('https://commons.wikimedia.org/wiki/File:'), 'Unknown host')
    return dict(author=author, page=info['descriptionurl'], url=url, terms=terms, licence=licence, credit=credit,
                evidence=field('ImageDescription'), size=info['size'], sha1=info['sha1'], duration=info['duration'])


def drum_notice(collection, row):
    meta = collection['metadata']
    name = row['title']
    key = LOOPS if row['labels']['cat:drum loop'] else HITS
    licence = meta['licenseurl'].replace('http://', 'https://')
    verify(meta['identifier'] == key and meta['creator'] == DRUMS and licence == LICENCES[TERMS[DRUMS]],
           'Changed drum collection, attribution or licence')
    files = [f for f in collection['files'] if f['name'] == name]
    verify(len(files) == 1 and files[0]['source'] == 'original' and files[0]['format'] == 'WAVE',
           'Missing or duplicate original WAV')
    info = files[0]
    return dict(author=DRUMS, page='https://archive.org/details/' + key,
                url='https://archive.org/download/' + key + '/' + quote(name), terms=TERMS[DRUMS],
                licence=licence, credit=meta['title'], evidence=plain(meta['description']),
                size=int(info['size']), sha1=info['sha1'], duration=float(info['length']))


def credits(folder, rows, download):
    pages = commons_pages(folder, rows, download)
    archives = {}
    for key in (LOOPS, HITS):
        raw = read(folder / (key + '.json'), 'https://archive.org/metadata/' + key, 400_000, download)
        archives[key] = json.loads(raw)
    sources = {}
    for row in rows:
        title = row['title']
        if row['author'] == DRUMS:
            key = LOOPS if row['labels']['cat:drum loop'] else HITS
            source = drum_notice(archives[key], row)
        else:
            source = commons_notice(pages[title], row)
        verify(row['evidence'] in source['evidence'] and 0 < source['size'] < 11_000_000
               and re.fullmatch('[0-9a-f]{40}', source['sha1']), 'Unexpected evidence or source file')
        sources[title] = source
    verify(len(set(s['sha1'] for s in sources.values())) == len(rows), 'Repeated source')
    return sources


def excerpt(raw, row, duration):
    import numpy as np
    import soundfile as sf

    with sf.SoundFile(io.BytesIO(raw)) as audio:
        verify(audio.samplerate == RATE and audio.channels in (1, 2) and abs(len(audio) / RATE - duration) < .01,
               'Unexpected source rate, channels or length')
        start = row['start']
        length = row['frames'] if row['frames'] is not None else len(audio)
        verify(0 <= start < start + length <= len(audio) and length <= SECONDS * RATE, 'Invalid excerpt')
        audio.seek(start)
        y = audio.read(length, always_2d=True, dtype='float64').mean(axis=1)
        verify(len(y) == length and np.max(np.abs(y)) <= 1 and np.mean(y ** 2) > 1e-7,
               'Silent, out of range or incomplete excerpt')
        return np.rint(y * 32767).astype('<i2'), length < len(audio)


def convert(folder, row, source, download):
    import soundfile as sf

    path = folder / 'cache' / source['sha1']
    if download and row['author'] != DRUMS and not path.exists():
        time.sleep(3)  # Space requests to Wikimedia. Propagate HTTP 429 without retrying.
    raw = read(path, source['url'], source['size'], download)
    verify(len(raw) == source['size'] and hashlib.sha1(raw, usedforsecurity=False).hexdigest() == source['sha1'],
           'Publisher checksum mismatch')
    pcm, cropped = excerpt(raw, row, source['duration'])
    target = audio_path(folder, row)
    if download:
        sf.write(target, pcm, RATE, subtype='PCM_16', compression_level=.3)
    result = dict(row, seconds=len(pcm) / RATE, stop=row['start'] + len(pcm), cropped=cropped,
                  sourceSha256=sha(raw), pcmSha256=sha(pcm.tobytes()), sha256=sha(target.read_bytes()))
    verify_audio(target, result)
    return result


def check(rows, seen, allowed):
    verify(len({r['id'] for r in rows}) == len(rows), 'Repeated ID')
    for row in rows:
        verify(row['pcmSha256'] not in seen, 'Repeated audio')
        seen.add(row['pcmSha256'])
        verify(len(row['labels']) == 1 and row['labels'].keys() <= allowed
               and all(type(v) is int and v in (0, 1) for v in row['labels'].values()), 'Unexpected truth')
    verify(sum(r['seconds'] for r in rows) <= 240, 'Audio budget exceeded')


def prepare(work, download=False):
    folder = work / 'catalog-producer'
    verify(not folder.resolve().is_relative_to(Path(__file__).resolve().parents[2]), 'Keep recordings outside Git')
    download = download and not (folder / 'test.json').exists()
    if download:
        for sub in ('cache', 'audio'):
            (folder / sub).mkdir(parents=True, exist_ok=True)
    entries = plan()
    sources = credits(folder, entries, download)
    verify(digest(entries) == PLAN and digest(sources) == CREDITS, 'Changed selection or credits')
    rows = [convert(folder, r, sources[r['title']], download) for r in entries]
    verify(digest(rows) == RECORDS, 'Changed recordings')
    seen = prior_pcm(work)
    for split in ('dev', 'test'):
        for sibling in work.glob('catalog-*/' + split + '.json'):
            if sibling.parent != folder:
                seen.update(r['pcmSha256'] for r in json.loads(sibling.read_text())['items'])
    check(rows, seen, {'cat:' + word for word in vocabulary(work)[0].values()})
    report = dict(coverage(rows), selectionSha256=PLAN, noticesSha256=CREDITS, testSha256=TEST,
                  seconds=sum(r['seconds'] for r in rows), intact=sum(not r['cropped'] for r in rows),
                  scope='Four producer contrasts. One creator per contrast. Diagnostic test only.')
    data = dict(report, items=rows, sources=sources, changes='Use [start, stop) in 44100 Hz frames. '
                'Downmix stereo to mono and convert to PCM16 FLAC. Each excerpt retains its source licence.')
    if download:
        write(folder / 'coverage.json', report)
        write(folder / 'provenance.json', data)
        write(folder / 'test.json', manifest(rows))
        (folder / 'README.md').write_text('# Producer controls\n\n' + __doc__ + """
See provenance.json for the artist, source and licence links, changes,
recording descriptions and excerpt boundaries. See commons.json and the
two collection JSON files for publisher metadata.
""")
    verify(json.loads((folder / 'provenance.json').read_text()) == data
           and json.loads((folder / 'coverage.json').read_text()) == report, 'Changed report')
    verify(load(folder / 'test.json', TEST) == manifest(rows), 'Changed test manifest')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    print(json.dumps(prepare(**vars(parser.parse_args())), indent=2))
