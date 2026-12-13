"""Build test-only controls for ride cymbal and bongo from CC0 acoustic hits.

    python scripts/upload-tags/catalog_percussion.py WORK --download
    python scripts/upload-tags/catalog_percussion.py WORK

Run after catalog.mjs, transfer.py and catalog_orchestra.py. The second
command checks the saved manifests and FLAC files offline. Reference build
uses curl, FFmpeg 7.1.5, NumPy and soundfile 0.14.0 (libsndfile 1.2.2).
Keep WORK outside Git. Share aggregate coverage only. Never fit on these hits.

Austin McMahon performed the Virtuosity Drums kit. Compare normal ride,
ride bell and flat ride against crash and open/closed hats. Use one stereo
mic position and one take per layer. Omit the flat ride played as a crash
and the sizzle crash. The kit is shared with the snare and tom controls
in catalog_orchestra.py. Preserve that artist group across manifests.

FreePats World Percussion credits Xavimart, Gonzalo and Roberto for the
January 2019 recordings of bongos and darbuka. Compare muted, high and low
bongos against three darbuka strokes recorded for the same collection.
Use the published mono files. No other microphone mixes or MIDI renders.

Neither the FreePats conga and claves (from VCSL) nor the Virtuosity
auxiliary percussion (includes VSCO 2 Pro) are eligible here. VCSL and
VSCO 2 CE appear in earlier training scripts. FreePats is available via
the app's sample pack importer. No direct use of the selected recordings
was found in the public training scripts. The original Git blob IDs were
also checked against the recursive trees of sgossner/VCSL at
c1ea7bcc3c7309650ab0da9d15c9cd1fbc4a4c7e and sgossner/VSCO-2-CE at
440300901dfe9275fd84e0b7763af1f8443ae62e. None matched. Exact byte and
PCM checks cannot rule out edited copies or exposure during private or
upstream training. Repeated hits from a single session are correlated.
"""
import argparse
import json
from pathlib import Path
from urllib.parse import quote

from catalog_freesound import RATE, SECONDS, digest, load, prior_pcm, rank, sha, verify, verify_audio, vocabulary, write
from catalog_orchestra import CC0, LIBRARIES, TEST as ORCHESTRA_TEST, coverage, encode, fetch, manifest

KIT, KIT_REVISION, KIT_README, KIT_CREDITS = LIBRARIES['kit']
SOURCES = {
    'kit': ('sfzinstruments/' + KIT, KIT_REVISION, 'LICENSE', KIT_README, KIT_CREDITS),
    'world': ('freepats/world-percussion', 'e54eb2912a0d6d4444ab205d52f778e27da0fc96',
              'LICENSE.txt', 'README.txt', 'b24e433686aa99d3960c2608780c446e53bd6353cd4e6d3daf2c318922922151'),
}
MAP = 'WorldPercussion 20200905.sfz'
MAP_SHA = '3117cd3bdaed4d4554dad2373e54a72632b2da717a94c3b3e8f9880c0b3d84c8'
PLAN = '074c0b8cb486ba0ddfbf7938353a1337fa6e5f717e4185590a1c27d20bd6b455'
CREDITS = '475d35383fc09f7d9385335264473c1e1d39ddd3402658cafc2cc52ece435aaa'
ORIGINALS = '404c1f48e18a5744185756cbee18f3c804384dbfe02dc606804c77b4b0490550'
RECORDS = 'f8bfa3c9bd168bb9d9c929412461c3409e5ebf333ac3297853ce6e8f213a0a9c'
TEST = 'd7230834e740342d2effc5a007110ea38958ae10e7ed0a1b1a25783ac3c6cb49'


def selections():
    """Fix the recording paths independently of model output."""
    for drum, attack, kind in [
        ('ride', 'ride', 'ride cymbal'), ('ride', 'bell', 'ride cymbal'),
        ('flatride', 'ride', 'ride cymbal'), ('crash', 'crash', 'crash cymbal'),
        ('hh', 'open', 'hi-hat'), ('hh', 'closed', 'hi-hat'),
    ]:
        # Three dynamic layers for each articulation. The hats have four.
        for layer in ((1, 2, 4) if drum == 'hh' else (1, 2, 3)):
            yield 'kit', kind, f'Samples/mid/{drum}/mid_{drum}_{attack}_vl{layer}_rr1.flac'
    # Published SFZ keys 51 (muted), 52 (high), 53 (low, both velocities).
    for name in ('2_08', '2_18', '2_19', '1_01', '1_02', '1_06', '2_06', '2_10', '2_11'):
        yield 'world', 'bongo', f'samples/Bongos/{name}.flac'
    # Keys 69–71. Match each bongo articulation count with a darbuka stroke.
    for name in ('doom_01', 'tak_02', 'pa_03'):
        for take in (1, 2, 3):
            yield 'world', 'darbuka', f'samples/Darbuka/{name}_{take:02d}.flac'


def labels(library, kind):
    if library == 'kit':
        tags = ('ride cymbal', 'crash cymbal', 'hi-hat')
        verify(kind in tags, 'Unexpected cymbal')
        return {'cat:' + tag: int(kind == tag) for tag in tags}
    verify(library == 'world' and kind in ('bongo', 'darbuka'), 'Unexpected hand drum')
    return {'cat:bongo': int(kind == 'bongo')}


def url(library, path):
    repo, revision = SOURCES[library][:2]
    return f'https://raw.githubusercontent.com/{repo}/{revision}/{quote(path)}'


def plan():
    entries = []
    for library, kind, path in selections():
        group = 'orchestra:' + rank('kit')[:16] if library == 'kit' else 'percussion:' + rank(SOURCES['world'][0])[:16]
        entries.append(dict(library=library, kind=kind, path=path, url=url(library, path),
                            id='percussion:' + rank(library, path)[:20], artist=group, labels=labels(library, kind)))
    return entries


def notices(directory):
    sources = {}
    for library, (repo, revision, licence, readme, expected) in SOURCES.items():
        legal = fetch(directory / f'{library}.LICENSE', url(library, licence), 100_000)
        verify(sha(legal) == CC0, 'Unexpected licence')
        credits = fetch(directory / f'{library}.README', url(library, readme), 100_000)
        verify(sha(credits) == expected, 'Unexpected credits')
        sources[library] = dict(licence='https://creativecommons.org/publicdomain/zero/1.0/',
                                url=f'https://github.com/{repo}/tree/{revision}', credits=credits.decode())
    mapping = fetch(directory / MAP, url('world', MAP), 100_000)
    verify(sha(mapping) == MAP_SHA, 'Changed instrument mapping')
    sources['world'].update(mapping=url('world', MAP), mappingSha256=MAP_SHA)
    return sources


def collect(directory, entries):
    cache = directory / 'cache'
    cache.mkdir(exist_ok=True)
    audio = directory / 'audio'
    audio.mkdir(exist_ok=True)
    # Verify the selected source bytes before decoding any of them.
    raws = [fetch(cache / (r['id'].split(':')[1] + '.source'), r['url'], 2_000_000) for r in entries]
    verify(digest([sha(raw) for raw in raws]) == ORIGINALS, 'Changed original files')
    return [dict(entry, **encode(raw, entry, audio / (entry['id'].split(':')[1] + '.flac')))
            for entry, raw in zip(entries, raws)]


def check(rows, seen, allowed):
    entries = plan()
    verify(digest(entries) == PLAN and len(rows) == len(entries), 'Changed sample selection')
    for key in ('id', 'url', 'sourceSha256', 'pcmSha256'):
        verify(len({row[key] for row in rows}) == len(rows), 'Repeated ' + key)
    verify(not seen.intersection(r['pcmSha256'] for r in rows), 'Recording used in another set')
    for entry, row in zip(entries, rows):
        verify(all(row[key] == value for key, value in entry.items()) and row['labels'].keys() <= allowed,
               'Changed source or labels')
        verify(not row['cropped'] and 0 < row['seconds'] <= SECONDS and
               abs(row['sourceSeconds'] - row['seconds']) <= 1 / RATE, 'Expected an intact recording')


def verify_set(work, sources, rows):
    verify(digest(sources) == CREDITS and digest(rows) == RECORDS, 'Changed sources or recordings')
    seen = prior_pcm(work)
    orchestra = load(work / 'catalog-orchestra/test.json', ORCHESTRA_TEST)
    seen.update(r['pcmSha256'] for r in orchestra['items'])
    for name in ('freesound', 'extra', 'synthetic', 'rare', 'short'):
        for split in ('dev', 'test'):
            path = work / ('catalog-' + name) / (split + '.json')
            if path.is_file():
                seen.update(r['pcmSha256'] for r in json.loads(path.read_text())['items'])
    check(rows, seen, {'cat:' + key for key in vocabulary(work)[0].values()})
    for row in rows:
        verify_audio(work / 'catalog-percussion/audio' / (row['id'].split(':')[1] + '.flac'), row)
    return dict(coverage(rows), selectionSha256=PLAN, originalsSha256=ORIGINALS, noticesSha256=CREDITS,
                testSha256=TEST, seconds=sum(r['seconds'] for r in rows), intact=len(rows),
                scope='Two matched acoustic comparisons. The kit also appears in the orchestra controls.')


def prepare(work, download=False):
    directory = work / 'catalog-percussion'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep audio and credits outside the repository')
    if download and not (directory / 'test.json').exists():
        directory.mkdir(exist_ok=True)
        entries = plan()
        verify(digest(entries) == PLAN, 'Changed sample selection')
        sources = notices(directory)
        rows = collect(directory, entries)
        report = verify_set(work, sources, rows)
        write(directory / 'provenance.json', dict(report, items=rows, sources=sources))
        write(directory / 'coverage.json', report)
        (directory / 'README.md').write_text('# Acoustic percussion controls\n\n' + __doc__ + '''
See provenance.json for credits, licences, identities, source URLs and checksums.
The only change is conversion of the complete files to 44.1 kHz mono 16-bit
FLAC. Judge only the labels marked for each item. The other tags are unknown.
''')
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
