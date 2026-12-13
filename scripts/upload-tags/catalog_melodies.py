"""Test solo violin against alto saxophone on single, high melodic parts.

Run python scripts/upload-tags/catalog_melodies.py WORK --download after
catalog_orchestra.py. Omit --download to verify offline. Keep WORK private.

Use the normal interpretation of each Expressive Solo Violin excerpt, one
stereo microphone pair. The comparison uses the first nine original lead
alto sax parts in sorted ChoraleBricks path order. Every clip is the first
15 s of its source, reduced to mono 44.1 kHz PCM16. These are different
pieces, recording setups and performers. Each collection counts as one
source. Neither the other takes nor the hall/studio conditions of any
performance are used. No fitting, tuning or model selection uses this set.
"""
import argparse
import hashlib
import json
from pathlib import Path

from catalog_freesound import digest, prior_pcm, rank, sha, verify, verify_audio, vocabulary, write
from catalog_orchestra import (ARCHIVE, CREDITS, RECORD, coverage, encode, extract, fetch, manifest,
                               wind_plan)

RECORDING = 'https://zenodo.org/api/records/5765676'
VIOLIN = 'violin / fiddle'
SAX = 'saxophone'
TRACKS = 'c1326edaae1eb33e6655724704e0bc196745664e28f61b69e4fafd639b16a59c'
TEST = "aa4447264cb1022387d312840b9455187969f9a34bb13495054058d299c2b45f"
SOURCES = "20676abb5ec9c16eff0b5e9b4c2d3a3f015149b4fce90cecc9c087a254d11a09"


def violin_files(record):
    meta = record['metadata']
    verify(record['doi'] == '10.5281/zenodo.5765676' and meta['license']['id'] == 'cc-by-4.0',
           'Unexpected recording or licence')
    names = {f['key']: f['checksum'].removeprefix('md5:') for f in record['files']
             if f['key'].lower().endswith('_normal_lr.wav')}
    verify(digest(names) == TRACKS and len(names) == 9, 'Unexpected violin performances')
    return dict(sorted(names.items()))


def labels(kind):
    verify(kind in (VIOLIN, SAX), 'Unsupported melody')
    return {'cat:' + name: int(kind == name) for name in (VIOLIN, SAX)}


def prepare(work):
    base = work / 'catalog-orchestra'
    winds = json.loads((base / 'provenance.json').read_text())['sources']
    verify(digest(winds) == CREDITS, 'Changed wind credits')
    entries = sorted(wind_plan((base / (ARCHIVE + '.suffix')).read_bytes(),
                               {'01_as': SAX}), key=lambda e: e['path'])[:9]
    out = work / 'catalog-melodies'
    audio, cache = out / 'audio', out / 'cache'
    for path in (audio, cache):
        path.mkdir(parents=True, exist_ok=True)
    record = json.loads(fetch(out / 'publisher.json', RECORDING, 250_000))
    for name, checksum in violin_files(record).items():
        entries.append(dict(library='violin', kind=VIOLIN, path=name, md5=checksum))
    meta = record['metadata']
    sources = dict(winds=winds['winds'],
                   violin=dict(url='https://doi.org/' + record['doi'], title=meta['title'],
                               licence='https://creativecommons.org/licenses/by/4.0/',
                               creators=[s['name'] for s in meta['creators']]))
    rows = []
    for e in entries:
        if e['kind'] == SAX:
            url = f'{RECORD}/files/{ARCHIVE}/content'
            raw = extract(fetch(cache / (str(e['start']) + '.bin'), url, e['size'], e['start']), e)
        else:
            url = f"{RECORDING}/files/{e['path']}/content"
            raw = fetch(cache / e['path'], url, 12_000_000)
            verify(hashlib.md5(raw, usedforsecurity=False).hexdigest() == e['md5'], 'Publisher checksum mismatch')
        key = rank(e['library'], e['path'])[:20]
        result = encode(raw, e, audio / (key + '.flac'), excerpt=15)
        rows.append(dict(e, id='melody:' + key, artist='orchestra:' + rank(e['library'])[:16],
                         url=url, labels=labels(e['kind']), **result))
    write(out / 'provenance.json', dict(sources=sources, items=rows,
                                        changes='First 15 seconds, converted to mono 44.1 kHz 16-bit FLAC.'))
    write(out / 'coverage.json', coverage(rows))
    write(out / 'test.json', manifest(rows))


def verify_saved(work):
    out = work / 'catalog-melodies'
    data = json.loads((out / 'provenance.json').read_text())
    raw = (out / 'test.json').read_bytes()
    rows = data['items']
    verify(sha(raw) == TEST and digest(data) == SOURCES and json.loads(raw) == manifest(rows),
           'Changed melodic performances')
    verify({VIOLIN, SAX} <= set(vocabulary(work)[0].values()), 'Missing picker entry')
    seen = prior_pcm(work)
    old = json.loads((work / 'catalog-orchestra/provenance.json').read_text())['items']
    for attr in ('sourceSha256', 'pcmSha256'):
        seen.update(r[attr] for r in old)
        for r in rows:
            verify(r[attr] not in seen, 'Repeated recording')
            seen.add(r[attr])
    for r in rows:
        verify(r['labels'] == labels(r['kind']) and r['seconds'] == 15, 'Changed reference')
        verify_audio(out / 'audio' / (r['id'].split(':')[1] + '.flac'), r)
    summary = coverage(rows)
    verify(summary == json.loads((out / 'coverage.json').read_text()), 'Changed counts')
    return summary


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    cli = parser.parse_args()
    directory = cli.work / 'catalog-melodies'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep recordings outside the checkout')
    if cli.download and not (directory / 'test.json').exists():
        prepare(cli.work)
    print(json.dumps(verify_saved(cli.work), indent=2))
