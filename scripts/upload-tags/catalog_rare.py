"""Fresh Freesound creator references for the five remaining coverage gaps.

Run after catalog_{freesound,extra,synthetic,orchestra}.py. Use their WORK
directory outside the repository, including the pinned Freesound metadata.
Requires curl, FFmpeg, PyArrow, NumPy and soundfile. All checks are offline
unless --download is specified.

    python scripts/upload-tags/catalog_rare.py WORK --download
    python scripts/upload-tags/catalog_rare.py WORK

In the first 16 listening sets only generated controls supplied positive
test examples for these five labels. We selected public
clips by creator descriptions, titles and tags after that coverage audit.
These are test-only probes, excluded from fitting and model selection.
A missing label means unknown. Report listed-tag recovery only. An uploaded
electronic sound can be a synthesizer patch or a creator-rendered effect.
It is independent of the generated test script. It need not be acoustic.

Selection used Freesound searches and the metadata from catalog_extra.py.
We reviewed explicit musical and tonal descriptions and kept intact clips
up to 30 seconds with CC0 or CC BY licences. Each author contributes at
most two. Four creators in the old dump pass its uploader exclusions.
The others have new names and IDs beyond the end of that snapshot.

The creator of one Vital brass effect supplied four tags describing it
as an electronic foghorn bass blast. The title also calls it a siren.
This weak reference cannot establish recognition of a particular genre.
The tape and vinyl stops include two different patches from one author.
The woody set includes one collection of hits described as ranging from
woody to glassy. The descriptor may apply to only part of the clip.

Public IDs make this tiny follow-up reproducible. The creator identity,
credit page, licence link and per-recording hashes stay in WORK. Publish
only aggregate counts. Do not redistribute any audio.
"""
import argparse
from collections import Counter
import html
import json
from pathlib import Path
import re
import subprocess
import time

from catalog_extra import META, inspect_page, verify_preview, words
from catalog_freesound import (EXCLUSIONS, SECONDS, artist, collect_one, digest, item, load, prior_pcm,
                               protected, sha, verify, verify_audio, vocabulary, write)

SOURCE = 'https://freesound.org'
# Search snapshot. The playlist and its evidence were locked before inference.
IDS = (32096, 489791, 498235, 532255, 685354, 686815, 746644, 762612, 786382, 788005, 792662,
       793423, 798973, 806082, 812364, 828854, 842904, 845410, 846670, 846671, 850960, 857698,
       858048, 861644, 862800, 872650, 876224, 878188, 881746, 881747, 882807)
TAGS = {'foghorn bass', 'gritty', 'record stop', 'synth pluck', 'woody'}
PLAN = 'c63225550197db90861e22fa19a3ef454b7a4b7f8fea88a3f7d1322d9956012c'
RECORDS = '3d8e433e29333fdfb3a74031a5ad37a3a79b13abbc2cf0184d8333dfb030e8d9'
TEST = '2f86afd4c8f1c546d49cf6d60dd3cb1b1466cd3dad976699573afbf147ce71b2'
EARLIER = {
    'extra': 'dcd9614db355437ade411455be72e2e8fe009b37151493cc563ef2942879f2c0',
    'freesound': '2c0aa8587f70ac116c21c9a4c24df55fee73a2e3c29287d323375a9fcc18e959',
}
OTHER_PCM = {
    'synthetic/dev': '83ada1b7fa269b3fa4fc1e6047c5cd7da3fa3477e1985b2dbd100b9ac4121deb',
    'synthetic/test': '66faab16577ab52f441b7506dcebb545146b6980134a33168ddd789b52677be4',
    'orchestra/test': 'd7a235efdac3c8eed9836011dd73a03851c2aa5aa990ffaf40915741cb8a8d7d',
}


def exclusions(work):
    """Keep earlier artists, account numbers, IDs and identical waveforms out."""
    blocked = load(work / 'catalog-freesound/exclusions.json', EXCLUSIONS)
    used = dict(artist=set(blocked['artists']), id=set(blocked['ids']), account=set(), pcmSha256=prior_pcm(work))
    for cohort, expected in EARLIER.items():
        data = json.loads((work / f'catalog-{cohort}/provenance.json').read_text())
        verify(digest(data['items']) == expected, 'Changed creator study')
        for rows in data['items'].values():
            for row in rows:
                used['artist'].add(artist(row['artist']))
                used['id'].add(row['id'])
                used['account'].add(row['preview'].split('_')[-1].split('-')[0])
                used['pcmSha256'].add(row['pcmSha256'])
    for cohort, expected in OTHER_PCM.items():
        records = load(work / f'catalog-{cohort}.json', expected)
        used['pcmSha256'].update(row['pcmSha256'] for row in records['items'])
    return used


def historical_uploaders(work):
    """A creator outside the old snapshot cannot be selected from its tag rows."""
    import pyarrow.parquet as pq

    path = work / 'meta/freesound_parquet.parquet'
    verify(sha(path.read_bytes()) == META, 'Unexpected Freesound metadata')
    users = set()
    latest = 0
    for batch in pq.ParquetFile(path).iter_batches(columns=['id', 'username'], use_threads=False):
        rows = batch.to_pydict()
        latest = max(latest, max(rows['id']))
        users.update(artist(name) for name in rows['username'] if name)
    return users, latest


def evidence(title, tags, description):
    """Screen only the fixed, individually reviewed public pages.

    A literal ship horn or a wooden object alone does not meet these rules.
    The bass test requires the creator to name all four properties together.
    """
    tags = {' '.join(words(t)) for t in tags}
    name = ' '.join(words(title))
    body = ' '.join(words(description))
    if {'foghorn', 'bass', 'synth', 'blast'} <= tags:
        return 'foghorn bass', 'tags:foghorn bass synth blast'
    if tags & {'tape stop', 'vinyl stop', 'tapestop'} and re.search(r'\b(?:tape|vinyl) stop\b', name):
        return 'record stop', 'title and tags:stop effect'
    if 'woody' in tags and 'dry' in tags and 'percussion' in tags:
        return 'woody', 'tags:woody dry percussion'
    for term in ['dry woody', 'woody echo', 'woody to glassy', 'wood like percussion', 'wood like one shot']:
        if f' {term} ' in f' {body} ':
            return 'woody', 'description:' + term
    music = {'guitar', 'drum', 'drums', 'snare', 'synth', 'loop', 'rhythm', 'bass', 'bassline'}
    if music.intersection(tags | set(name.split()) | set(body.split())):
        for where, tokens in [('tag', tags), ('title', name.split()), ('description', body.split())]:
            if 'gritty' in tokens:
                return 'gritty', where + ':gritty'
    for where, value in [('title', name), ('description', body)]:
        if re.search(r'\b(?:synth plucks?|plucky synth|synthesiz(?:ed|er) plucked string|plucked synth)\b', value):
            return 'synth pluck', where + ':synth pluck'
    tokens = tags | set(name.split()) | set(body.split())
    if {'pluck', 'plucks', 'plucky'} & tokens and {'synth', 'synthesizer', 'serum', 'phaseplant'} & tokens:
        return 'synth pluck', 'context:pluck synth'
    raise ValueError('Missing creator evidence')


def owner(key, url):
    match = re.fullmatch(fr'https://freesound\.org/people/([\w.\-]+)/sounds/{key}/', url)
    verify(match and match[1] not in {'.', '..'}, 'Invalid recording URL')
    return match[1]


def metadata(key, url, page):
    name = owner(key, url)
    info = inspect_page(key, page)
    verify('dropped' not in info, 'Unlicensed, missing or ineligible recording')
    verify_preview(key, info)
    verify(f'data-sound-page-url="{SOURCE}/s/{key}/"' in page and f'href="/people/{name}/sounds/{key}/"' in page
           and f'data-user-id="{info["account"]}"' in page
           and f'data-sound-id="{key}"' in page, 'Recording page or account changed')
    title = re.search(r'data-title="([^"]+)"', page)
    desc = re.search(r'<div id="soundDescriptionSection">(.*?)</div>', page, re.S)
    verify(title and desc, 'Incomplete sound page')
    title = html.unescape(title[1])
    description = ' '.join(html.unescape(re.sub(r'<[^>]*>', ' ', desc[1])).split())
    tags = re.findall(r'href="/browse/tags/([^/"]+)/"', page)
    label, reason = evidence(title, tags, description)
    return dict(id=key, artist=artist(name), username=name, url=url, title=title, labels=[label],
                evidence=reason, protected=protected(name), **info)


def request(url, head=False):
    command = ['curl', '-q', '-fsS', '--proto', '=https', '--max-filesize', '1700000', '--max-time', '35',
               '--connect-timeout', '15', '--retry', '2', '--user-agent',
               'Mozilla/5.0 (DGE research; non-commercial label evaluation)']
    if head:
        command += ['--head', '-o', '/dev/null', '-w', '%{redirect_url}']
    time.sleep(.5)
    return subprocess.check_output([*command, url]).decode()


def lookup(directory, number):
    key = str(number)
    path = directory / 'pages' / (key + '.json')
    if not path.exists():
        url = request(f'{SOURCE}/s/{key}/', head=True)
        owner(key, url)  # Check the destination before following the public short link.
        write(path, metadata(key, url, request(url)))
    return json.loads(path.read_text())


def validate_sources(rows, used, history):
    """Reject a reused ID, creator or account even when a name has changed."""
    users, latest = history
    for r in rows:
        key, user = r['id'], r['username']
        verify(key.isdigit() and owner(key, r['url']) == user and artist(user) == r['artist'],
               'Changed creator identity')
        verify_preview(key, r)
        verify(0 < r['sourceSeconds'] <= SECONDS and len(r['labels']) == 1
               and r['labels'][0] in TAGS and r['evidence'], 'Invalid reference')
        verify(r['protected'] == protected(user) and
               (r['protected'] or (int(key) > latest and r['artist'] not in users)),
               'Possible historical training uploader')
        for field in ('id', 'artist', 'account'):
            verify(r[field] not in used[field], 'Reused ' + field)
    verify(len(rows) == len({r['id'] for r in rows}), 'Repeated sound')
    verify(max(Counter(r['artist'] for r in rows).values(), default=0) <= 2, 'Repeated artist limit')
    verify(len({r['artist'] for r in rows}) == len({r['account'] for r in rows})
           == len({(r['artist'], r['account']) for r in rows}), 'Conflicting account identities')


def summary(rows):
    by_tag = {}
    for tag in sorted(TAGS):
        data = [r for r in rows if tag in r['labels']]
        verify(data, 'Missing test reference')
        by_tag[tag] = dict(positives=len(data), artists=len({r['artist'] for r in data}),
                           protected=sum(r['protected'] for r in data))
    return dict(clips=len(rows), labels=len(TAGS), artists=len({r['artist'] for r in rows}),
                seconds=sum(r['seconds'] for r in rows), protected=sum(r['protected'] for r in rows),
                licences=Counter(r['licence'] for r in rows), byLabel=by_tag,
                metadataSha256=PLAN, resultSha256=RECORDS, testSha256=TEST,
                truth='Creator-supplied positives only. Never score missing words as negatives.',
                limitations='Private training exposure remains unknown. One electronic foghorn example. '
                            'Sources include synth patches, rendered effects and recordings.')


def verify_result(directory, rows, seen):
    """Every creator reference must have an intact, distinct and pinned waveform."""
    verify(digest(rows) == RECORDS, 'Changed source or audio manifest')
    for row in rows:
        verify(not row['cropped'] and 0 < row['seconds'] <= SECONDS
               and abs(row['sourceSeconds'] - row['seconds']) < .12, 'Incomplete audio')
        verify(row['pcmSha256'] not in seen, 'Repeated recording')
        seen.add(row['pcmSha256'])
        verify_audio(directory / 'audio' / (row['id'] + '.flac'), row)
    return dict(items=[item(r) for r in rows], tags=sorted(TAGS))


def prepare(work, download):
    directory = work / 'catalog-rare'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
           'Keep media and credits outside the repository')
    verify(TAGS <= set(vocabulary(work)[0].values()), 'Unexpected tag name')
    used = exclusions(work)
    history = historical_uploaders(work)
    if download:
        for folder in ['audio', 'pages', 'records']:
            (directory / folder).mkdir(parents=True, exist_ok=True)
        sources = [lookup(directory, key) for key in IDS]
        verify(digest(sources) == PLAN, 'Creator evidence changed')
        validate_sources(sources, used, history)
        rows = [r | collect_one(r, directory) for r in sources]
    else:
        data = json.loads((directory / 'provenance.json').read_text())
        rows = data['items']['test']
        validate_sources(rows, used, history)
    manifest = verify_result(directory, rows, used['pcmSha256'])
    report = summary(rows)
    provenance = dict(report, items={'test': rows})
    if download:
        write(directory / 'test.json', manifest)
        write(directory / 'provenance.json', provenance)
        write(directory / 'coverage.json', report)
        (directory / 'README.md').write_text('# Creator coverage supplement\n\n' + __doc__ + '''
The local provenance.json lists all authors, titles, credit pages,
licence links, requested audio previews and tag evidence. The only
transformation is decoding the complete high-quality MP3 preview to
44.1 kHz mono, 16-bit FLAC. Preserve these credits with the local study.
''')
    verify(load(directory / 'test.json', TEST) == manifest
           and json.loads((directory / 'provenance.json').read_text()) == provenance
           and json.loads((directory / 'coverage.json').read_text()) == report, 'Inconsistent saved study')
    return report


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('work', type=Path)
    cli.add_argument('--download', action='store_true')
    print(json.dumps(prepare(**vars(cli.parse_args())), indent=2))
