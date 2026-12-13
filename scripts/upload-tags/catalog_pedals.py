"""Prepare and verify matched private guitar and bass effect comparisons.

    python scripts/upload-tags/catalog_pedals.py WORK --download
    python scripts/upload-tags/catalog_pedals.py WORK

Run after the other catalog controls. The second command verifies offline.
The reference build used soundfile 0.14.0, libsndfile 1.2.2 and NumPy.
Keep original recordings, source notices, edits and individual decisions in
WORK outside the repository. Each excerpt retains the source licence. Credit
the listed author and link to the recording and licence for each adaptation.
Publish aggregate diagnostics only. No training, tuning or model selection.

Hombre and Skimel document the bypass followed by the effect. Match the same
part of a repeating passage using waveform alignment, leaving margins around
the change. These can include backing tracks. Skimel's real guitar goes
through an amp and chorus simulation. Use one rendition of that guitar take.
Sentree demonstrates three flangers on distorted bass. Use only the first,
with its bypass. Sky99 demonstrates chorus and reverb on the same guitar.
The two files have identical unprocessed introductions. Count that excerpt
once, as a shared control. The processed sections are different performances.
For the latter three files, use the pauses between disclosed conditions.

Only the explicitly effect-free passage vs deliberately strong amp reverb
tests dry and reverberant. Natural room sound may be present. Other bypasses
control only the named effect. A recording with distortion or backing tracks
need not be dry. Creators, parts and gear recur. No use of these recordings
was found in public training scripts. Pretraining exposure is unknown.
"""
import argparse
import hashlib
import html
import json
from pathlib import Path
import re
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from catalog_freesound import RATE, SECONDS, digest, load, prior_pcm, rank, sha, verify, verify_audio, vocabulary, write
from catalog_orchestra import coverage, manifest
from catalog_solos import LICENCES, audio_path

API = 'https://commons.wikimedia.org/w/api.php'
TERMS = {'Hombre': 'CC BY-SA 4.0', 'Skimel': 'CC BY-SA 4.0', 'Sky99': 'CC BY-SA 3.0', 'Sentree': 'CC0'}
# Title, credited artist, effect, bypass start, effect start and common
# length. All boundaries are sample frames at 44.1 kHz with exclusive ends.
REPEATS = (
    ('Chous off on Picking.ogg', 'Hombre', 'chorused', 154350, 607950, 352800),
    ('Chous off on Strumming.ogg', 'Hombre', 'chorused', 154350, 607950, 352800),
    ('Verzerrte Gitarre mit Chorus off on.ogg', 'Hombre', 'chorused', 110250, 463050, 308700),
    ('Amplitube analog chorus rack demo (dry then with chorus) mono.ogg', 'Skimel', 'chorused',
     11025, 693040, 639450),
    ('Picking Flanger off on.ogg', 'Hombre', 'flanged', 110250, 517327, 352800),
    ('Strumming Flanger off on.ogg', 'Hombre', 'flanged', 110250, 551250, 396900),
    ('Metal Flanger off on.ogg', 'Hombre', 'flanged', 99225, 534184, 396900),
)
BASS = 'Flanger with distorted electric bass.flac'
CHORUS = 'Demo chorus.ogg'
ROOM = 'Demo reverb.ogg'
AUTHORS = {**{t: a for t, a, *_ in REPEATS}, BASS: 'Sentree', CHORUS: 'Sky99', ROOM: 'Sky99'}
CREDITS = '8521b07ffb95b1a56d850225237dde35876fa3584bb37faa6a38693cd8e544af'
PLAN = 'cce0c72167b570d359f1c41e51323ad4f2fd736431e308196ad4b8ada1d6f029'
RECORDS = 'd196d954fbb916897557924e4e9f1717e17b509c2e96d29f274c300ba1e2fd39'
TEST = '4111902a5c2f58ce1468286277d4795e89f055bd05e1a759281a1077c84a99cf'


def read(path, url, limit, download):
    if not path.is_file():
        verify(download, 'Missing offline source')
        # One request only. Propagate 429 without retrying or continuing.
        request = Request(url, headers={'User-Agent': 'DGEaudio-evaluation/1.0 '
                                       '(https://github.com/chrisatom1998/document-graph-explorer)'})
        with urlopen(request, timeout=40) as response:
            data = response.read(limit + 1)
            verify(response.status == 200 and 0 < len(data) <= limit, 'Unexpected response')
        path.write_bytes(data)
    verify(0 < path.stat().st_size <= limit, 'Unexpected cached source')
    return path.read_bytes()


def notice(page):
    title = page['title'].removeprefix('File:')
    verify(title in AUTHORS and len(page['imageinfo']) == 1, 'Unknown or duplicate recording')
    info = page['imageinfo'][0]
    metadata = info['extmetadata']

    def field(key):
        return html.unescape(re.sub('<[^>]*>', '', metadata[key]['value'])).strip()

    author = AUTHORS[title]
    licence = field('LicenseUrl').replace('http://', 'https://').removesuffix('deed.en').rstrip('/') + '/'
    terms = TERMS[author]
    verify(field('Artist') == author and field('Credit') == 'Own work'
           and field('LicenseShortName') == terms and licence == LICENCES[terms], 'Changed attribution or licence')
    url = info['url'].partition('?')[0]
    verify(url.startswith('https://upload.wikimedia.org/wikipedia/commons/')
           and info['descriptionurl'].startswith('https://commons.wikimedia.org/wiki/File:')
           and 0 < info['size'] < 2_000_000 and re.fullmatch('[a-f0-9]{40}', info['sha1']), 'Unexpected original')
    return dict(title=title, author=author, page=info['descriptionurl'], url=url, terms=terms, licence=licence,
                evidence=field('ImageDescription'), size=info['size'], sha1=info['sha1'], duration=info['duration'])


def credits(folder, download):
    query = dict(action='query', prop='imageinfo', iiprop='url|extmetadata|size|sha1|mime',
                 titles='|'.join('File:' + t for t in AUTHORS), format='json')
    data = read(folder / 'credits.json', API + '?' + urlencode(query), 350_000, download)
    pages = json.loads(data)['query']['pages']
    rows = [notice(p) for p in pages.values()]
    sources = {r['title']: r for r in rows}
    verify(len(rows) == len(sources) and sources.keys() == AUTHORS.keys(), 'Incomplete credits')
    return sources


def plan():
    def row(title, start, stop, labels, *other):
        return dict(id='pedal:' + rank(title, str(start))[:20], artist='pedal:' + rank(AUTHORS[title])[:16],
                    title=title, start=start, stop=stop, sharedWith=list(other),
                    labels={'cat:' + label: value for label, value in labels.items()})

    rows = []
    for title, _, effect, start, wet, length in REPEATS:
        rows.append(row(title, start, start + length, {effect: 0}))
        rows.append(row(title, wet, wet + length, {effect: 1}))
    rows.append(row(BASS, 0, 205065, {'flanged': 0}))
    rows.append(row(BASS, 224910, 429975, {'flanged': 1}))
    rows.append(row(CHORUS, 26460, 242550, {'chorused': 0, 'dry': 1, 'reverberant': 0}, ROOM))
    rows.append(row(CHORUS, 273420, 764253, {'chorused': 1}))
    rows.append(row(ROOM, 263718, 694575, {'dry': 0, 'reverberant': 1}))
    return rows


def original(directory, source, download):
    import io
    import numpy as np
    import soundfile as sf

    raw = read(directory / source['sha1'], source['url'], source['size'], download)
    verify(len(raw) == source['size'] and hashlib.sha1(raw, usedforsecurity=False).hexdigest() == source['sha1'],
           'Publisher checksum mismatch')
    x, rate = sf.read(io.BytesIO(raw), always_2d=True, dtype='float64')
    verify(rate == RATE and x.shape[1] in (1, 2) and abs(len(x) / RATE - source['duration']) < .01,
           'Invalid audio source rate, channels or length')
    y = x.mean(axis=1)
    verify(np.max(np.abs(y)) < 1, 'Invalid or clipped samples')
    return y, sha(raw)


def excerpts(signal, rows, repeated):
    import numpy as np

    chunks = []
    previous = 0
    for row in rows:
        first, last = row['start'], row['stop']
        verify(previous <= first < last <= len(signal) and last - first <= RATE * SECONDS, 'Invalid excerpt')
        chunk = signal[first:last]
        verify(np.mean(chunk ** 2) > 1e-7, 'Silent excerpt')
        chunks.append(chunk)
        previous = last
    if repeated:
        a, b = chunks
        verify(len(a) == len(b), 'Different excerpt lengths')
        similarity = np.sum(a * b) / np.sqrt(np.sum(a * a) * np.sum(b * b))
        verify(.6 < similarity < .99, 'Unmatched or identical sections')
    else:
        # Exclude the transition itself. Both sides of each boundary are quiet.
        for row in rows:
            for sample in (row['start'], row['stop']):
                margin = signal[max(0, sample - 882):sample + 882]
                verify(np.mean(margin ** 2) < 1e-5, 'No separation between sections')
    return chunks


def convert(folder, item, chunk, source_digest, download):
    import numpy as np
    import soundfile as sf

    path = audio_path(folder, item)
    pcm = np.rint(chunk * 32767).astype('<i2')
    if download:
        sf.write(path, pcm, RATE, subtype='PCM_16', compression_level=.3)
    record = dict(item, seconds=len(chunk) / RATE, cropped=True, sourceSha256=source_digest,
                  pcmSha256=sha(pcm.tobytes()), sha256=sha(path.read_bytes()))
    verify_audio(path, record)
    return record


def collect(folder, sources, entries, download):
    import numpy as np

    rows = []
    shared = None
    for title in AUTHORS:
        y, original_hash = original(folder / 'cache', sources[title], download)
        selected = [r for r in entries if r['title'] == title]
        chunks = excerpts(y, selected, title not in (BASS, CHORUS, ROOM))
        if title == CHORUS:
            shared = chunks[0]
        if title == ROOM:
            verify(shared is not None and np.array_equal(shared, y[26460:242550]), 'Changed common introduction')
        rows.extend(convert(folder, r, chunk, original_hash, download) for r, chunk in zip(selected, chunks))
    return rows


def prepare(work, download=False):
    folder = work / 'catalog-pedals'
    verify(not folder.resolve().is_relative_to(Path(__file__).resolve().parents[2]), 'Keep recordings outside Git')
    download = download and not (folder / 'test.json').exists()
    if download:
        for d in ('cache', 'audio'):
            (folder / d).mkdir(parents=True, exist_ok=True)
    sources = credits(folder, download)
    entries = plan()
    verify(digest(sources) == CREDITS and digest(entries) == PLAN, 'Changed selection or credits')
    allowed = {'cat:' + label for label in vocabulary(work)[0].values()}
    verify(all(row['labels'].keys() <= allowed for row in entries), 'Unknown picker entry')
    rows = collect(folder, sources, entries, download)
    verify(digest(rows) == RECORDS and len(rows) == len(entries), 'Changed recordings')
    seen = prior_pcm(work)
    for split in ('dev', 'test'):
        for sibling in work.glob('catalog-*/' + split + '.json'):
            if sibling.parent != folder:
                seen.update(r['pcmSha256'] for r in json.loads(sibling.read_text())['items'])
    for row in rows:
        verify(row['pcmSha256'] not in seen, 'Repeated audio')
        seen.add(row['pcmSha256'])
    report = dict(coverage(rows), selectionSha256=PLAN, noticesSha256=CREDITS, testSha256=TEST,
                  seconds=sum(r['seconds'] for r in rows), intact=0,
                  scope='Guitar and bass effects. Four creators. One shared bypass. Test only.')
    data = dict(report, items=rows, sources=sources, changes='Trim at [start, stop) in 44100 Hz frames. '
                'Downmix stereo to mono and convert to 16-bit FLAC. Each excerpt retains its source licence.')
    if download:
        write(folder / 'provenance.json', data)
        write(folder / 'coverage.json', report)
        write(folder / 'test.json', manifest(rows))
        (folder / 'README.md').write_text('# Guitar effect controls\n\n' + __doc__ + """
See credits.json for publisher records and provenance.json for source
credits, notices, links, licence terms and excerpt sample positions.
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
