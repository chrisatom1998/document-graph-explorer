"""Verify crackle and radio noise against physical playback controls.

    python scripts/upload-tags/catalog_media.py WORK --download
    python scripts/upload-tags/catalog_media.py WORK

Run after the other catalog controls. Use the same FFmpeg and libsndfile
versions as catalog_keys.py. Keep all audio, credits and individual scores
outside Git. No training, threshold tuning or model selection uses this set.

BigSoundBank explicitly tags all three LP starts/ends as Crackle. Exclude
#2547 because it appears to contain #0588. The radio channel changes are
identified as radio crackle. Only #0313 also has an explicit Static tag.
OpenGameArt's Radio Noise 1 is a real receiver capture at 8 kHz. Use its
first 30 s. Resampling cannot restore frequencies above 4 kHz. Negative
controls are fast-forward and rewind mechanisms with manual or automatic
stops. The lack of an annotation is never a negative. Vinyl surface noise
is left unknown for static. No change of playback speed implies that music
itself slowed down. In particular, no record stop labels are derived here.

The LP and cassette recordings share a creator with other controls. The
two static positives come from different recordists than the four cassette
controls. Source, level, equipment and bandwidth are potential confounds.
The public training scripts reference other OpenGameArt assets. No direct
use of these recordings was found. Upstream and private exposure is unknown.
"""
import argparse
import json
from pathlib import Path

from catalog_freesound import digest, load, prior_pcm, rank, verify, verify_audio, vocabulary, write
from catalog_keys import AUTHOR, BANK, LICENCE, check_controls, collect, credit
from catalog_orchestra import coverage, fetch, manifest

RADIO = 'DenisChardonnet'
RECEIVER = 'https://opengameart.org/content/radio-noise-1'
SAMPLE = 'https://opengameart.org/sites/default/files/radio_noise_loop.wav'
RECORDINGS = {
    'turntable': ('vinyl-disc-start-s0587', 'vinyl-disc-end-s0588', 'vinyl-disc-start-2-s2876'),
    'radio': ('crackling-radio-1-s0312',),
    'radio static': ('crackling-radio-2-s0313',),
    'cassette': ('cassette-player-rewind-and-stop-s0566', 'cassette-player-rewind-and-end-s0567',
                 'cassette-player-forward-and-stop-s0568', 'cassette-player-forward-and-end-s0569'),
}
PLAN = '9843a73b8b5141606d6675cb8212c58141669be2a724d82680baa3b965cf654b'
CREDITS = '55fbc0fe030c5561a7a496a19cc4837b00ff16c7af095187c37356495373f8c1'
ORIGINALS = '2f620b7960da214b5bec9bdfed32b998dcb882cf8e1ac7d422bcb351c62e28ce'
RECORDS = 'c6384a33111af451a635f02a59507d581956023f67772e9fed0743b5fecc1660'
TEST = '47770eca66c924a80686679a9cdefa44fc20839e0eca230484165b9694eac9c4'


def labels(kind):
    verify(kind in (*RECORDINGS, 'receiver'), 'Unknown media source')
    tags = {'cat:vinyl crackle': int(kind == 'turntable')}
    if kind in ('radio static', 'receiver', 'cassette'):
        tags['cat:static noise'] = int(kind != 'cassette')
    return tags


def plan():
    entries = []
    for kind, pages in RECORDINGS.items():
        for page in pages:
            author = RADIO if kind.startswith('radio') else AUTHOR
            entries.append(dict(library=kind, path=page + '.html', author=author,
                                artist='keys:' + rank(author)[:16], id='media:' + rank(kind, page)[:20],
                                url=f'{BANK}/UPLOAD/bwf-en/{page[-4:]}.wav', labels=labels(kind)))
    entries.append(dict(library='receiver', path='radio_noise_loop.wav', author='Kresiek The Furry',
                        artist='media:' + rank('Kresiek The Furry')[:16], id='media:' + rank(SAMPLE)[:20],
                        url=SAMPLE, labels=labels('receiver')))
    return entries


def notice(entry, html):
    author, kind = entry['author'], entry['library']
    if kind == 'receiver':
        desc = 'This is real noise from a radio captured on a Uniden SDS100.'
        verify(f'<meta name="dcterms.creator" content="{author}"' in html
               and f'<meta name="description" content="{desc}"' in html
               and "href='http://creativecommons.org/publicdomain/zero/1.0/'" in html
               and SAMPLE in html and 'XeonFolf' in html, 'Changed receiver credits or recording')
        return dict(url=RECEIVER, author=author, credit='XeonFolf', description=desc,
                    licence=LICENCE, listedSeconds=55, rate=8000)
    expected = ('lp turntable. crunches.' if kind == 'turntable' else 'cassette player:' if kind == 'cassette'
                else 'crackling by radio.')
    record = credit(entry, html, author=author, expected=expected)
    if kind in ('turntable', 'radio static'):
        tag = 'Crackle' if kind == 'turntable' else 'Static'
        verify(f"href='/search?q={tag.lower()}'>#{tag}</a>" in html, f'Missing explicit {tag} tag')
        record['tag'] = tag
    return dict(record, author=author)


def notices(directory, entries):
    bank, extra = {}, {}
    for entry in entries:
        receiver = entry['library'] == 'receiver'
        path = directory / ('receiver.html' if receiver else entry['path'])
        url = RECEIVER if receiver else BANK + '/' + entry['path']
        data = fetch(path, url, 600_000)
        (extra if receiver else bank)[entry['path']] = notice(entry, data.decode())
    return dict(bank=dict(licence=LICENCE, url=BANK + '/licenses.html', pages=bank), receiver=extra)


def verify_set(work, sources, rows):
    verify(digest(plan()) == PLAN and digest(sources) == CREDITS and digest(rows) == RECORDS,
           'Changed media selection, provenance or recordings')
    seen = prior_pcm(work)
    for split in ('dev', 'test'):
        for path in work.glob('catalog-*/' + split + '.json'):
            if path.parent.name == 'catalog-media':
                continue
            other = json.loads(path.read_text())['items']
            seen.update(r['pcmSha256'] for r in other)
    check_controls(rows, seen, {'cat:' + key for key in vocabulary(work)[0].values()}, plan(), 'receiver')
    for row in rows:
        verify_audio(work / 'catalog-media/audio' / (row['id'].split(':')[1] + '.flac'), row)
    return dict(coverage(rows), selectionSha256=PLAN, noticesSha256=CREDITS, originalsSha256=ORIGINALS,
                testSha256=TEST, seconds=sum(r['seconds'] for r in rows), intact=sum(not r['cropped'] for r in rows),
                scope='Three LP and two static positives. Cassette controls. Three creators.')


def prepare(work, download=False):
    directory = work / 'catalog-media'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep recordings outside the repository')
    if download and not (directory / 'test.json').exists():
        directory.mkdir(exist_ok=True)
        entries = plan()
        verify(digest(entries) == PLAN, 'Changed media plan')
        sources = notices(directory, entries)
        verify(digest(sources) == CREDITS, 'Changed licences or credits')
        rows = collect(directory, entries, sources, expected=ORIGINALS, extra_pages=sources['receiver'])
        report = verify_set(work, sources, rows)
        write(directory / 'provenance.json', dict(report, items=rows, sources=sources))
        write(directory / 'coverage.json', report)
        (directory / 'README.md').write_text('# Physical playback controls\n\n' + __doc__ + """
See provenance.json for the source pages, CC0 notices and checksums.
Files use mono 44,100 Hz 16-bit FLAC. Original scanner credit XeonFolf.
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
