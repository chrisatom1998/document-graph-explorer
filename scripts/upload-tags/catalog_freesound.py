"""Creator-labelled Freesound controls for the expanded upload test.

python scripts/upload-tags/catalog_freesound.py WORK
python scripts/upload-tags/catalog_freesound.py WORK --download
python scripts/upload-tags/catalog_freesound.py WORK --check-extra

Run after catalog.mjs and transfer.py --download. Collecting previews requires
curl, ffmpeg, NumPy and soundfile >=0.13. Keep WORK/catalog-freesound outside
the checkout. Only coverage.json is a shareable aggregate. No inference,
private libraries, API keys or model decisions are used to choose these files.
After collecting catalog_extra.py, --check-extra verifies all four partitions.

The pinned Freesound manifests supply a hash-defined held-out uploader split.
We exclude all known training IDs and artists, all FSD50K development and
evaluation metadata and the public reserved families. "protected" also means
the author passed the two alternative exclusion rules of prepare-freesound.py.
Earlier private training files cannot be checked exhaustively and the previous
heads have been scored on parts of the original sets. These are supplementary
controls only. Neither side of this diagnostic can be used for fitting.

The selector reuses uploader tag/title mappings and single-tag aliases.
The evidence check removes ambiguous aliases before scoring. counts.json
contains candidate counts. Only coverage.json describes the final set.
Positives are weak, including for files longer than the provided excerpt.
Omitted labels are unknown. Measure recovery only, never classify a missing
tag as a false alarm. Credit creators using the local provenance.json and the
per-recording CC0 or CC BY 3.0/4.0 page and license URLs. No audio is published.
"""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

DOCS = Path(__file__).resolve().parents[2] / 'docs/evaluations'
DATA = {
    'dj-effects-2026-10-06/clips.json': '5e3d1a9b5cfc1d9c60974d3f5470b4adc7823755ce7a85163d693329766ffa0a',
    'dj-effects-2026-10-06/candidates.json': 'a7ab86e33a031e86b3f0c49bb607dfa2f20b31353523d82ce028b7f5943aef24',
    'dj-effects-2026-10-09/clips.json': '230d2954af4dbd22585d1efa218bdb190d975351f4424d34049f25700af3e87b',
    'tag-heads-2026-10-09/clips.json': '6fdb5b225dddab50981ad4888254d6bc9d802d514e71c31592b87ddfbaaa77f9',
    'short-clips-2026-10-04/reserved-test-families.json': '66460890f0484303bfede839fe1fd5d6740b0cb29da302d3037b516c1fc0f602',
    'synth-clips-2026-10-05/reserved-test-families.json': '733e4470f0d2f6a12ebb0d0f15432855924d435a4050df7d59ba313a95bd030d',
}
META = {
    'dev': 'b31a2eb130aea6d545d4b48511b24dfd0120420567a8d1066c52d54968bb3735',
    'eval': 'ced921d00c4f7ace86b92c259689a1a40a8452808e93235021165ad2d8b77e6c',
}
VOCAB = 'bcc1aec338d4349dc198ecb8c8c26e326efdc81f15c544faeb7809513fae03e3'
EXCLUSIONS = 'ef0dfc0884c4e5fbc500aa14ae011f84bf25bb10044b039ad16a2e4e780e1c41'
PRIOR_PCM = 'c78f31719d7c45b93a2fb62c66a1c15b79604ac68fa33eacd72d52aaf5cd0830'
TRANSFER_PCM = '13cefbc846a36efb5dce57f3bc73154966e3b0f066883d822ccdd42f9381471f'
SEED = 'dge-creator-controls-v1'
SPLITS = ['dev', 'test']
PER_TAG = 12
LIMIT = 600
RATE = 44100
SECONDS = 30
# Covers >34 seconds at MP3's maximum 320 kbps without downloading multi-minute
# recordings. Require a complete 30-second cut for any prefix of this size.
PREFIX = 1_400_000

# Exact individual uploader tags only. Skip ambiguous short names, effects
# with a common non-musical meaning and generic mood/genre descriptions.
AMBIGUOUS = {
    '8 bit', 'blast', 'break', 'bright', 'chorus', 'clap', 'crackle', 'crash', 'dark', 'delay',
    'dirty', 'downer', 'drone', 'echo', 'fill', 'foghorn', 'glitch', 'gritty', 'growl', 'horn',
    'impact', 'lead', 'muffled', 'neuro', 'noise', 'pluck', 'plucked', 'reverse', 'ride', 'rolling',
    'saturated', 'scratch', 'sequence', 'sequencer', 'slide', 'smooth', 'snap', 'soundscape', 'stab',
    'static', 'sweep', 'texture', 'tops', 'turntable', 'vowel', 'walking', 'warm', 'wind', 'wobble',
}


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def digest(value):
    return sha(json.dumps(value, sort_keys=True).encode())


def rank(*parts):
    return sha('|'.join(parts).encode())


def verify(condition, message):
    if not condition:
        raise ValueError(message)


def load(path, expected):
    raw = path.read_bytes()
    verify(sha(raw) == expected, 'Unexpected input digest: ' + str(path))
    return json.loads(raw)


def artist(name):
    return name.casefold().strip()


def norm(text):
    return re.sub('[-_ ]+', ' ', text.casefold()).strip()


def vocabulary(work):
    raw = json.loads((work / 'catalog.json').read_text())['raw']
    mapping = {r['label']: [r['aliases'], r['pickerKey']] for r in raw}
    verify(len(raw) == len(mapping) and digest(mapping) == VOCAB, 'Catalog mapping changed')
    merged, words = {}, defaultdict(set)
    for label, (aliases, key) in mapping.items():
        target = key.split(':', 1)[1]
        merged[label] = target
        for token in [label, *aliases]:
            word = norm(token)
            if len(word) >= 4 and word not in AMBIGUOUS:
                words[word].add(target)
    return merged, {k: next(iter(v)) for k, v in words.items() if len(v) == 1}


def eligible(row):
    # The DJ effects holdout by uploader is independent of another historical
    # Freesound source. That run's train ID list isn't public.
    name = row['username']
    return (name.strip() and row['split'] == 'heldout'
            and int(rank('dj-effects', name)[:8], 16) % 4 == 0
            and re.fullmatch(r'https?://creativecommons\.org/(?:publicdomain/zero/1\.0|licenses/by/[34]\.0)/?',
                             row['licence']) is not None)


def protected(name):
    # Exclusion rules from scripts/audio-model/prepare-freesound.py.
    return (int(rank('dge-audio-model-freesound-test', name)[:8], 16) % 10 == 0
            or int(rank('synth-fresh-up', 'freesound-user:' + name)[:8], 16) % 5 == 0)


def sources(work):
    ids, users, pool = set(), set(), []
    for split, expected in META.items():
        meta = load(work / 'meta' / (split + '_clips_info_FSD50K.json'), expected)
        ids.update(meta)
        users.update(artist(x.get('uploader', '')) for x in meta.values())
    for split in ['train', 'tune', 'eval', 'transfer']:
        for row in json.loads((work / split / 'items.json').read_text())['items']:
            verify(row['id'].split(':')[-1] in ids and artist(row['artist'].removeprefix('freesound-user:')) in users,
                   'A previously used uploader or recording is missing in FSD metadata')
    for name, expected in DATA.items():
        data = load(DOCS / name, expected)
        if 'reserved-test-families' in name:
            ids.update(map(str, data.get('freesoundIds', [])))
            users.update(artist(s.removeprefix('freesound-user:')) for key in ['freesoundUploaders', 'fsdUploaders']
                         for s in data.get(key, []))
        else:
            pool.extend(data['clips'])
    for r in pool:
        if r['split'] != 'heldout':
            ids.add(str(r['freesoundId']))
            users.add(artist(r['username']))
    # Other data builders can exclude our entire candidate pool before we
    # begin any downloads, even if only a fraction prove usable.
    exclusions = dict(ids=sorted(ids | {str(i['freesoundId']) for i in pool}),
                      artists=sorted((users | {artist(i['username']) for i in pool}) - {''}))
    verify(sha((json.dumps(exclusions) + '\n').encode()) == EXCLUSIONS, 'Mismatched source exclusions')
    return pool, ids, users, exclusions


def candidates(rows, prior_ids, prior_users, merged, words):
    out = {}
    for r in rows:
        key = str(r['freesoundId'])
        name = artist(r['username'])
        if key in prior_ids or name in prior_users or 'preview' not in r or not eligible(r):
            continue
        url = r['preview']
        verify(key.isdigit() and re.fullmatch(fr'https://cdn\.freesound\.org/previews/{int(key) // 1000}/{key}_\d+-hq\.mp3',
                                               url), 'Unexpected preview path')
        inherited = {merged[tag] for tag in r['labels'] if tag in merged}
        exact = {words[norm(token)] for token in r['tags'].split(',') if norm(token) in words}
        if not inherited and not exact:
            continue
        metadata = dict(id=key, artist=name, username=r['username'], url=r['url'], licence=r['licence'],
                        preview=url, title=r['title'], protected=protected(r['username']))
        record = out.setdefault(key, dict(metadata, inherited=[], exact=[], labels=[]))
        verify(all(record[k] == v for k, v in metadata.items()), 'Conflicting source metadata')
        record['exact'] = sorted(exact)
        record['inherited'] = sorted(set(record['inherited']) | inherited)
        record['labels'] = sorted(set(record['inherited']) | exact)
    return list(out.values())


def divide(rows):
    """Balance rare-label support without splitting any uploader across partitions."""
    support = Counter(t for r in rows for t in r['labels'])
    by_user = defaultdict(Counter)
    for r in rows:
        by_user[r['artist']].update(r['labels'])
    counts = {s: Counter() for s in SPLITS}
    sizes = Counter()
    result = {}
    for user in sorted(by_user, key=lambda u: (min(support[t] for t in by_user[u]), rank(SEED, u))):
        def score(split):
            # Give each artist one vote per label. Distribute rare tags first.
            missing = sum((PER_TAG - min(PER_TAG, counts[split][t])) / support[t] for t in by_user[user])
            return (-missing, sizes[split], rank(SEED, user, split))
        chosen = min(SPLITS, key=score)
        result[user] = chosen
        counts[chosen].update(by_user[user])
        sizes[chosen] += 1
    return {s: [r for r in rows if result[r['artist']] == s] for s in SPLITS}


def select(rows, available=None, accepted=()):
    """Round-robin by label, favor protected and distinct artists for each label."""
    pool = defaultdict(list)
    counts, seen, artists = Counter(), set(), Counter()
    for r in rows:
        if available is None or r['id'] in available:
            for tag in r['labels']:
                pool[tag].append(r)
    selected = []
    by_label = defaultdict(Counter)

    def add(row):
        selected.append(row)
        seen.add(row['id'])
        counts.update(row['labels'])
        artists[row['artist']] += 1
        for tag in row['labels']:
            by_label[tag][row['artist']] += 1

    for row in accepted:
        add(row)
    order = sorted(pool, key=lambda tag: (len(pool[tag]), tag))
    for step in range(1, PER_TAG + 1):
        for tag in order:
            if len(selected) >= LIMIT:
                return selected
            if counts[tag] >= step:
                continue
            options = [r for r in pool[tag] if r['id'] not in seen]
            if not options:
                continue

            def priority(r):
                author = r['artist']
                return (not r['protected'], by_label[tag][author], artists[author],
                        -sum(counts[t] < step for t in r['labels']), rank(SEED, tag, r['id']))

            add(min(options, key=priority))
    return selected


PLAN = '8a44b2350984c1215f5aa6f0d12387bea3ab23b45bc42a8ee17c0394b48985b9'
ANNOTATIONS = 'fcd8c7e7ccaffd9c5f0348e5191b98186bc1bc0b20f04c36d5b078dc678d41d5'


def annotate(row):
    """Screen uploader aliases independently of the frozen sampling order.

    In this snapshot, 'one shot' is the only exact alias for plucked. It
    also describes rimshots. Likewise AdLib can refer to a sound card,
    a wineglass can hum, and acoustic instruments can play arpeggios.
    Require an appropriate source for such alias-based positives.
    """
    required = {'vocal ad-lib': 'voice', 'vocal hum': 'voice',
                'synth arpeggio': 'synthesizer', 'snare roll': 'snare'}
    exact = [tag for tag in row['exact'] if tag != 'plucked'
             and (tag not in required or required[tag] in row['labels'])]
    labels = sorted(set(row['inherited']) | set(exact))
    verify(labels, 'No supported annotation')
    return dict(row, labels=labels, exact=exact)


def write(path, value):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(value, sort_keys=True, indent=2, allow_nan=False) + '\n')
    tmp.replace(path)


def plan(work):
    pool, ids, users, exclusions = sources(work)
    merged, words = vocabulary(work)
    rows = candidates(pool, ids, users, merged, words)
    groups = divide(rows)
    choices = {name: select(items) for name, items in groups.items()}
    verify(digest(choices) == PLAN, 'Selection changed')
    directory = work / 'catalog-freesound'
    directory.mkdir(exist_ok=True)
    (directory / 'exclusions.json').write_text(json.dumps(exclusions) + '\n')
    write(directory / 'plan.json', choices)
    counts = {}
    for key, items in [('all', rows), ('protected', [r for r in rows if r['protected']]), *choices.items()]:
        counts[key] = Counter(t for i in items for t in i['labels'])
        print(key, len(items), 'previews,', len(counts[key]), 'labels', flush=True)
    write(directory / 'counts.json', counts)
    annotated = {split: [annotate(row) for row in rows] for split, rows in choices.items()}
    verify(digest(annotated) == ANNOTATIONS, 'Changed creator evidence')
    write(directory / 'annotations.json', annotated)
    return groups, choices


def read_pcm(origin):
    # Decode an extra second to detect and report cropping. Ignore embedded
    # art, titles and tags. No track metadata is copied into the FLAC.
    command = ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1',
               '-f', 'mp3', '-i', str(origin), '-map', '0:a:0', '-t', str(SECONDS + 1),
               '-ac', '1', '-ar', str(RATE), '-f', 's16le', 'pipe:1']
    data = subprocess.check_output(command, timeout=45)
    limit = SECONDS * RATE * 2
    return data[:limit], len(data) > limit


def verify_audio(path, record):
    import soundfile as sf

    verify(sha(path.read_bytes()) == record['sha256'], 'Changed FLAC')
    decoded, rate = sf.read(path, dtype='int16')
    verify(rate == RATE and decoded.ndim == 1 and len(decoded) / RATE == record['seconds']
           and sha(decoded.astype('<i2').tobytes()) == record['pcmSha256'], 'FLAC conversion changed PCM')


def collect_one(row, directory):
    import shutil

    key = row['id']
    path = directory / 'audio' / (key + '.flac')
    cache = directory / 'records' / (key + '.json')
    if cache.exists():
        r = json.loads(cache.read_text())
        if r.get('dropped') in ('404', '410', 'empty audio'):
            return r
        if 'prefixSha256' in r and path.is_file():
            verify_audio(path, r)
            return r
    if shutil.disk_usage(directory).free < 1_850_000_000:
        raise OSError('Insufficient disk space, resume with --download after making space')
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        source = Path(tmp) / 'preview.mp3'
        target = Path(tmp) / path.name
        transfer = subprocess.run(
            ['curl', '-q', '-sS', '--proto', '=https', '--retry', '2', '--max-time', '70',
             '--connect-timeout', '20', '--range', f'0-{PREFIX - 1}', '--max-filesize', str(PREFIX),
             '-w', '%{response_code}', '-o', str(source), row['preview']], capture_output=True, text=True)
        status = transfer.stdout
        if status in ('404', '410'):
            result = {'dropped': status}
        else:
            if transfer.returncode or status not in ('200', '206'):
                raise OSError(f"Preview {key}, HTTP {status}: {transfer.stderr}")
            pcm, cropped = read_pcm(source)
            verify(cropped or source.stat().st_size < PREFIX, f'Incomplete MP3 prefix {key}')
            if not pcm or not any(pcm):
                result = {'dropped': 'empty audio'}
            else:
                import numpy as np
                import soundfile as sf
                sf.write(target, np.frombuffer(pcm, dtype='<i2'), RATE, subtype='PCM_16', compression_level=0.3)
                result = dict(seconds=len(pcm) / (RATE * 2), cropped=cropped, bytes=target.stat().st_size,
                              prefixSha256=sha(source.read_bytes()), sha256=sha(target.read_bytes()),
                              pcmSha256=sha(pcm))
                verify_audio(target, result)
                target.replace(path)
    write(cache, result)
    return result


def prior_pcm(work):
    prior = json.loads((work / 'transfer/prior-pcm.json').read_text())
    other = json.loads((work / 'transfer/records.json').read_text())
    other = {key: row['pcmSha256'] for key, row in other.items()}
    for hashes, expected in [(prior, PRIOR_PCM), (other, TRANSFER_PCM)]:
        verify(sha(json.dumps(hashes, sort_keys=True, separators=(',', ':')).encode()) == expected,
               'Missing or changed prior recordings')
    return set(prior.values()) | set(other.values())


def download(work, groups, initial):
    directory = work / 'catalog-freesound'
    for sub in ['audio', 'records']:
        (directory / sub).mkdir(exist_ok=True)
    seen = prior_pcm(work)
    selected = {s: [] for s in SPLITS}
    pending = initial
    dropped, attempted = {}, set()
    # Consume each pass in deterministic order irrespective of network timing.
    with ThreadPoolExecutor(max_workers=3) as pool:
        while any(pending.values()):
            jobs = [(s, row) for s in SPLITS for row in pending[s]]
            futures = [pool.submit(collect_one, row, directory) for _, row in jobs]
            for i, ((split, row), job) in enumerate(zip(jobs, futures)):
                meta = job.result()
                key = row['id']
                attempted.add(key)
                if 'dropped' in meta:
                    dropped[key] = meta['dropped']
                elif meta['pcmSha256'] in seen:
                    dropped[key] = 'duplicate'
                else:
                    selected[split].append({**row, **meta})
                    seen.add(meta['pcmSha256'])
                if i % 25 == 0 or i + 1 == len(jobs):
                    print(i + 1, '/', len(jobs), 'previews processed,', len(dropped), 'omitted', flush=True)
            pending = {}
            for split, rows in groups.items():
                ready = selected[split]
                remaining = {r['id'] for r in rows} - attempted
                pending[split] = select(rows, remaining, ready)[len(ready):]
    return selected, dropped


def coverage(rows):
    """Only counts leave the private working directory."""
    by_tag = {}
    for tag in sorted({t for r in rows for t in r['labels']}):
        members = [r for r in rows if tag in r['labels']]
        by_tag[tag] = dict(positives=len(members), artists=len({r['artist'] for r in members}),
                           protected=sum(r['protected'] for r in members), cropped=sum(r['cropped'] for r in members),
                           exactTag=sum(tag in r.get('exact', []) for r in members))
    return dict(clips=len(rows), artists=len({r['artist'] for r in rows}), labels=len(by_tag),
                protected=sum(r['protected'] for r in rows), cropped=sum(r['cropped'] for r in rows),
                byLabel=by_tag)


def item(row):
    return dict(id='freesound:' + row['id'], artist='freesound-user:' + row['artist'],
                labels={'cat:' + tag: 1 for tag in row['labels']},
                **{k: row[k] for k in ['seconds', 'sha256', 'pcmSha256', 'protected', 'cropped']})


def check_extra(work):
    """Check actual scoring manifests against provenance and across all partitions."""
    used = {'id': set(), 'pcmSha256': prior_pcm(work), 'artist': set(), 'account': set()}
    summary = {}
    for source in ['freesound', 'extra']:
        directory = work / ('catalog-' + source)
        data = json.loads((directory / 'provenance.json').read_text())
        verify(digest(data['items']) == data['resultSha256'], 'Provenance changed')
        summary[source] = {'resultSha256': data['resultSha256']}
        for split in SPLITS:
            rows = data['items'][split]
            actual = json.loads((directory / (split + '.json')).read_text())['items']
            verify(actual == [item(r) for r in rows], 'Manifest does not match provenance')
            values = {k: set() for k in used}
            for r in rows:
                match = re.search(fr"/{int(r['id'])}_(\d+)-hq\.mp3$", r['preview'])
                verify(match and match[1] == r.get('account', match[1]), 'Invalid preview account')
                values['account'].add(match[1])
                values['artist'].add(artist(r['artist']))
                values['id'].add(r['id'])
                values['pcmSha256'].add(r['pcmSha256'])
            verify(len(values['id']) == len(values['pcmSha256']) == len(rows), 'Duplicate recording')
            for key, group in values.items():
                verify(not group & used[key], f'Shared {key} in {source} {split}')
                used[key].update(group)
            summary[source][split] = {k: len(v) for k, v in values.items()}
    return summary


def save(directory, selected, dropped):
    tags = sorted({tag for rows in selected.values() for r in rows for tag in r['labels']})
    artists, ids, pcm = set(), set(), set()
    for rows in selected.values():
        users = {r['artist'] for r in rows}
        verify(not users & artists, 'Shared uploader across partitions')
        artists.update(users)
        for r in rows:
            verify(r['pcmSha256'] not in pcm and r['id'] not in ids, 'Repeated recording')
            verify(r['labels'] and 0 < r['seconds'] <= SECONDS, 'Empty labels or invalid duration')
            ids.add(r['id'])
            pcm.add(r['pcmSha256'])
    for split, rows in selected.items():
        write(directory / (split + '.json'), dict(items=[item(r) for r in rows], tags=tags))
    report = dict(selectionSha256=PLAN, annotationsSha256=ANNOTATIONS, sources=DATA, exclusionsSha256=EXCLUSIONS,
                  metadata=META, catalogSha256=VOCAB, priorPcmSha256=PRIOR_PCM, transferPcmSha256=TRANSFER_PCM,
                  resultSha256=digest(selected), labels=len(tags), omitted=Counter(dropped.values()),
                  splits={s: coverage(rows) for s, rows in selected.items()},
                  truth='Weak creator positives only. Missing labels are unknown. Do not use omissions as negatives.',
                  protected='Additional uploader exclusions from the historical Freesound tagger training script.',
                  scope='Previous heads were scored on portions of the underlying held-out sets. '
                        'The public files cannot exclude every private training source.')
    write(directory / 'provenance.json', dict(report, dropped=dropped, items=selected))
    write(directory / 'coverage.json', report)
    (directory / 'README.md').write_text('# Freesound creator controls\n\n' + __doc__.split('\n', 1)[1] + '''
The local plan was recorded before downloading or scoring. Entire artists
stay together. Aim for 12 clips per label on each side with more evidence
possible from tags on other selected clips. The sampler favors protected
and diverse uploaders and can include more than one clip by the same person.
The raw sampler uses app aliases. annotations.json records the subsequent
evidence check. A one-shot tag alone does not establish a plucked sound.
Bare arpeggio, ad-lib, humming or drum roll need evidence of a synth,
voice or snare as appropriate. This does not change which audio is used.
The exact preview and source page URLs, creator name, title, license, source
checksums and transformations are in provenance.json. The local FLAC files
are mono, 44,100 Hz, PCM 16-bit. Cropped items use the first 30 seconds.
''')
    print('Final selection digest', digest(selected), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    options = parser.add_mutually_exclusive_group()
    options.add_argument('--download', action='store_true')
    options.add_argument('--check-extra', action='store_true')
    args = parser.parse_args()
    if args.check_extra:
        print(json.dumps(check_extra(args.work), indent=2))
        raise SystemExit
    groups, initial = plan(args.work)
    if args.download:
        selected, dropped = download(args.work, groups, initial)
        annotated = {s: [annotate(row) for row in rows] for s, rows in selected.items()}
        save(args.work / 'catalog-freesound', annotated, dropped)
