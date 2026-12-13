"""Freeze a second FSD50K evaluation set from previously unused uploaders.

Run "python scripts/upload-tags/transfer.py WORK" for availability first.
Add --download to retrieve the pinned recordings and verify PCM separation.
The evaluator can then use --set WORK/transfer/transfer.json --audio-dir
WORK/audio --audio-ext .flac. This script never reads or produces predictions.
"""
import argparse
import csv
import hashlib
import json
import subprocess
import sys
import tempfile
import threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fsd import BASELINE, REPO, REVISION, fetch, inspect_wav

original_path = sys.path[:]
try:
    sys.path.insert(0, str(BASELINE))
    from build_set import EVAL_LABELS, SEED, build, reserved_rule
finally:
    sys.path[:] = original_path

ROOT = BASELINE.parents[1]
SOURCE = f'https://huggingface.co/datasets/{REPO}'
METADATA = {
    'eval.csv': 'ef861a4619691783bfceb7f43e1a395dcf969150ba4ad34dcb36b93abd26b3d6',
    'eval_clips_info_FSD50K.json': 'ced921d00c4f7ace86b92c259689a1a40a8452808e93235021165ad2d8b77e6c',
}
PREVIOUS = ('tag-baseline-2026-10-31', 'tag-fix-2026-10-31/dev-set',
            'tag-step3-2026-10-31/judge-set-drums-any')
EXCLUSIONS = '6cdab39d4d2ab1c69a2bff11844990b0277462ceb9428f89e5c9e4653f7301a1'
SELECTION = 'd26d56b6ec6b43dbeae71ab3c908f1b2bf8f8c3063dd5786e491a178a5ff7d24'
PRIOR_PCM = 'c78f31719d7c45b93a2fb62c66a1c15b79604ac68fa33eacd72d52aaf5cd0830'
TRANSFER_PCM = '13cefbc846a36efb5dce57f3bc73154966e3b0f066883d822ccdd42f9381471f'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def uploader(name):
    return name.strip().casefold()


def exclusions(work):
    excluded, artists = {}, set()

    def add(key, user):
        source, _, number = key.partition(':')
        if source not in ('fsd50k-dev', 'fsd50k-eval') or not number.isdigit() or not uploader(user):
            raise ValueError('Bad prior clip ID or missing uploader')
        part = source.removeprefix('fsd50k-')
        if excluded.setdefault(number, part) != part:
            raise ValueError('Conflicting FSD50K partitions')
        artists.add(uploader(user))

    for name in ('train', 'tune', 'eval'):
        data = json.loads((work / name / 'items.json').read_text())
        if data['revision'] != REVISION or data['source'] != SOURCE:
            raise ValueError(f'{name} has the wrong FSD50K revision')
        for row in data['items']:
            add(row['id'], row['artist'].removeprefix('freesound-user:'))
    for folder in PREVIOUS:
        with (ROOT / 'docs/evaluations' / folder / 'manifest.csv').open() as f:
            for row in csv.DictReader(f):
                add(row['id'], row['uploader'])
    if digest([sorted(excluded), sorted(artists)]) != EXCLUSIONS:
        raise ValueError('Prior benchmark IDs or uploaders changed')
    return excluded, artists


def select(rows, info, excluded, artists, reserved):
    def skip(key, user):
        return key in excluded or not uploader(user) or uploader(user) in artists or reserved(key, user)

    # All remaining clips fit the selection limit. Large caps retain every
    # eligible clip, including those from prolific uploaders and clean negatives.
    limit = len(rows)
    return build(rows, info, limit, limit, limit, skip)[:3]


def prepare(work):
    for name, expected in METADATA.items():
        if sha(work / 'meta' / name) != expected:
            raise ValueError('Unexpected metadata digest for ' + name)
    with (work / 'meta/eval.csv').open() as f:
        rows = list(csv.DictReader(f))
    info = json.loads((work / 'meta/eval_clips_info_FSD50K.json').read_text())
    excluded, artists = exclusions(work)
    tags, clips, items = select(rows, info, excluded, artists, reserved_rule())
    if not items or len(items) > 1800 or len({i['id'] for i in items}) != len(items):
        raise ValueError('Empty, duplicated or unexpectedly large transfer set')
    metadata = dict(source=SOURCE, revision=REVISION, split='eval (transfer holdout, never for tuning)',
                    labelOverrides=EVAL_LABELS, labelmap='scripts/audio-model/labelmap.py FSD50K',
                    seed=SEED, selection='all eligible', tags=tags, excludedSha256=EXCLUSIONS)
    counts = Counter(t for c in clips for t in c['labels'])
    summary = dict(metadataSha256=METADATA, priorClips=len(excluded), priorUploaders=len(artists),
                   clips=len(items), uploaders=len({uploader(c['uploader']) for c in clips}),
                   negatives=sum(not c['tags'] for c in clips),
                   positives={t: counts[t] for t in tags},
                   positiveUploaders={t: len({uploader(c['uploader']) for c in clips if t in c['labels']})
                                      for t in tags},
                   selectionSha256=digest(dict(metadata, items=items)))
    if summary['selectionSha256'] != SELECTION:
        raise ValueError('Transfer selection changed')
    return metadata, info, clips, items, excluded, summary


def save(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, sort_keys=True, allow_nan=False, separators=(',', ':')) + '\n')
    tmp.replace(path)


def previous_pcm(work, excluded):
    """Inspect shared WAVs without changing them. Retrieve legacy-only recordings transiently."""
    out = work / 'transfer'
    legacy = out / 'prior-extra.json'
    extra = json.loads(legacy.read_text()) if legacy.exists() else {}
    missing = {k for k in excluded if not (work / 'audio' / (k + '.wav')).is_file()}

    def old_digest(key):
        if key in extra:
            return extra[key]
        with tempfile.TemporaryDirectory(dir=out) as temp:
            path = Path(temp) / (key + '.wav')
            fetch(f'clips/{excluded[key]}/{key}.wav', path)
            return inspect_wav(path)[1]

    with ThreadPoolExecutor(4) as pool:
        keys = sorted(missing)
        for i, (key, hash_) in enumerate(zip(keys, pool.map(old_digest, keys)), 1):
            extra[key] = hash_
            if i % 25 == 0 or i == len(missing):
                save(legacy, extra)
                print('prior uncached', i, '/', len(missing), flush=True)
    hashes = {k: extra[k] if k in missing else inspect_wav(work / 'audio' / (k + '.wav'))[1]
              for k in sorted(excluded)}
    print('prior clips', len(hashes), 'distinct waveforms', len(set(hashes.values())), flush=True)
    return hashes


def convert(wav, flac):
    """Store lossless audio for --audio-ext .flac and verify the decoded 44.1 kHz PCM."""
    seconds, pcm = inspect_wav(wav)
    ffmpeg = ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '1', '-i']
    subprocess.run([*ffmpeg, str(wav), '-map_metadata', '-1', '-threads', '1', '-c:a', 'flac',
                    '-compression_level', '5', '-fflags', '+bitexact', str(flac)], check=True)
    raw = subprocess.check_output([*ffmpeg, str(flac), '-f', 's16le', 'pipe:1'])
    if hashlib.sha256(raw).hexdigest() != pcm or len(raw) != round(seconds * 44100) * 2:
        raise ValueError('PCM changed during compression for ' + wav.name)
    return dict(seconds=seconds, pcmSha256=pcm, fileSha256=sha(flac), bytes=flac.stat().st_size)


def download(work, clips):
    folder = work / 'transfer' / 'records'
    folder.mkdir(exist_ok=True)
    audio = work / 'audio'
    audio.mkdir(exist_ok=True)
    keys = [c['fname'] for c in clips]
    if not all(k.isascii() and k.isdigit() for k in keys):
        raise ValueError('Invalid FSD50K IDs')
    sizes = {k: (audio / (k + '.flac')).stat().st_size for k in keys if (audio / (k + '.flac')).is_file()}
    lock = threading.Lock()

    def retrieve(key):
        file = audio / (key + '.flac')
        record = folder / (key + '.json')
        if file.exists():
            data = json.loads(record.read_text())
            if data['fileSha256'] != sha(file):
                raise ValueError('Cached transfer audio changed for ' + key)
            return data
        with tempfile.TemporaryDirectory(dir=folder) as temp:
            source, dest = audio / (key + '.wav'), Path(temp) / file.name
            if not source.exists():
                source = Path(temp) / source.name
                fetch(f'clips/eval/{key}.wav', source)
            data = convert(source, dest)
            with lock:
                sizes[key] = data['bytes']
                # Leave headroom for four workers' temporary WAVs and metadata.
                if sum(sizes.values()) > 940_000_000:
                    raise ValueError('Transfer would exceed the 1 GB disk budget')
                save(record, data)
                dest.replace(file)
            return data

    records = {}
    with ThreadPoolExecutor(4) as pool:
        for i, (key, row) in enumerate(zip(keys, pool.map(retrieve, keys)), 1):
            records[key] = row
            if i % 50 == 0 or i == len(keys):
                print('transfer', i, '/', len(keys), sum(sizes.values()), 'bytes', flush=True)
    return records


def filter_audio(clips, items, previous, records):
    """Drop prior audio and repeated PCM. build_set orders clips by numeric ID."""
    if set(records) != {c['fname'] for c in clips}:
        raise ValueError('Incomplete transfer audio')
    prior = set(previous.values())
    seen, dropped, pairs = set(), {}, []
    for clip, item in zip(clips, items, strict=True):
        key = clip['fname']
        if item['id'] != 'fsd50k-eval:' + key:
            raise ValueError('Mismatched transfer clip and annotation')
        pcm = records[key]['pcmSha256']
        if pcm in prior or pcm in seen:
            dropped[key] = 'prior' if pcm in prior else 'repeated'
            continue
        seen.add(pcm)
        pairs.append((clip, item))
    if not pairs:
        raise ValueError('No unique transfer audio remains')
    return pairs, dropped


def export(work, metadata, info, clips, items, previous, records):
    pairs, dropped = filter_audio(clips, items, previous, records)
    out = work / 'transfer'
    plain = dict(metadata, items=[item for _, item in pairs])
    named = dict(metadata, items=[dict(item, name=info[c['fname']]['title']) for c, item in pairs])
    save(out / 'items.json', plain)
    save(out / 'durations.json', {i['id']: records[c['fname']]['seconds'] for c, i in pairs})
    with (out / 'manifest.csv').open('w', newline='') as f:
        writer = csv.writer(f)
        writer.writerow(['id', 'uploader', 'licence', 'fsd50k_classes', 'tags_present'])
        for clip, item in pairs:
            writer.writerow([item['id'], clip['uploader'], info[clip['fname']]['license'],
                             ';'.join(clip['classes']), ';'.join(clip['labels'])])
    provenance = dict(source=SOURCE, revision=REVISION, selectionSha256=SELECTION,
                      excludedSha256=EXCLUSIONS, priorPcmSha256=digest(previous),
                      pcmSha256=digest({k: value['pcmSha256'] for k, value in records.items()}),
                      fileHashesSha256=digest({k: value['fileSha256'] for k, value in records.items()}),
                      itemsSha256=sha(out / 'items.json'), manifestSha256=sha(out / 'manifest.csv'),
                      dropped=dropped, clips=len(pairs), uploaders=len({uploader(c['uploader']) for c, _ in pairs}),
                      audioExt='.flac', bytes=sum(r['bytes'] for r in records.values()))
    save(out / 'transfer.json', named)
    save(out / 'provenance.json', dict(provenance, transferSha256=sha(out / 'transfer.json')))
    print('transfer', len(pairs), 'verified, excluded', Counter(dropped.values()), 'bytes', provenance['bytes'])


def main(work, retrieve):
    metadata, info, clips, items, excluded, summary = prepare(work)
    out = work / 'transfer'
    out.mkdir(exist_ok=True)
    save(out / 'availability.json', summary)
    print(json.dumps(summary, indent=2))
    if retrieve:
        previous = previous_pcm(work, excluded)
        if digest(previous) != PRIOR_PCM:
            raise ValueError('Prior benchmark waveforms changed')
        records = download(work, clips)
        if digest({k: r['pcmSha256'] for k, r in records.items()}) != TRANSFER_PCM:
            raise ValueError('Transfer waveforms changed')
        export(work, metadata, info, clips, items, previous, records)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    args = parser.parse_args()
    main(args.work, args.download)
