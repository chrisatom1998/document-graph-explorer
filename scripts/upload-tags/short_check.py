"""Test-only FSD50K one-shots from additional uploaders, after the release choice.

Run after transfer.py and the catalog controls through catalog_rare.py. Requires
curl, PyArrow, NumPy, soundfile 0.14.0 and libsndfile 1.2.2. Keep the complete
WORK/catalog-short folder outside Git. Only coverage.json contains aggregates.

    python scripts/upload-tags/short_check.py WORK --download
    python scripts/upload-tags/short_check.py WORK

Use all eligible FSD50K dev-validation clips through 2.25 seconds. Never
select by label, fit on these data, change a cutoff or choose a model with
this result. The earlier experiments drew many rare sounds from this pool,
leaving mostly field effects and animals. Older classifiers used dev-val
for validation. Private or pretraining exposure cannot be ruled out.
"""
import argparse
from collections import Counter
import csv
import json
from pathlib import Path
import subprocess
import unicodedata
import wave

from astra import LABELS
from catalog_extra import META as SNAPSHOT
from catalog_freesound import (DATA, DOCS, META, RATE, digest, load, prior_pcm, sha,
                               verify, verify_audio, vocabulary, write)
from catalog_rare import EARLIER, OTHER_PCM, RECORDS as RARE
from catalog_references import FSD50K, FSD_CSV, fsd_labels, label_tags, picker_keys
from fsd import BASE, REPO, REVISION
from prepare import LICENSES
from transfer import exclusions, reserved_rule

TRANSFER = '7f3feaa477b43aa60ffb7ac6f92f26c97f6b028609633466ed76074dc24efdd5'
FILES = '033622962e92b7b7cc2f434c43e2547c09a173152640921de7c0b0b7927b0b3b'
PLAN = 'b016229428f8a54a0a01f3eb6fe41c6eb84ffa0c94502a3650e815172399434b'
TEST = 'b7bc3354f5059464f0e1178652f4df6ddc4b2ddcc57adcfdd8157ff6bbab8bbb'
MAX_FRAMES = 99_225
# The pinned mirror stores mono 16-bit 44.1 kHz WAVs with 78-byte headers.
# Verify the actual frame count and decoded samples again before evaluation.
MAX_BYTES = 78 + MAX_FRAMES * 2
CURL = ['curl', '-q', '-fsSL', '--proto', '=https', '--connect-timeout', '15',
        '--max-time', '60', '--retry', '4', '--max-filesize']


def norm(text):
    return ' '.join(unicodedata.normalize('NFKC', text or '').casefold().split())


def snapshot_names(work, ids):
    import pyarrow.parquet as pq

    path = work / 'meta/freesound_parquet.parquet'
    verify(sha(path.read_bytes()) == SNAPSHOT, 'Different Freesound metadata')
    names = {}
    for batch in pq.ParquetFile(path).iter_batches(columns=['id', 'username'], use_threads=False):
        data = batch.to_pydict()
        for key, name in zip(data['id'], data['username']):
            if str(key) in ids and name:
                names[str(key)] = name
    return names


def history(work, info, used, authors):
    prior = prior_pcm(work)
    titles = {norm(info[key]['title']) for key in used}
    for path, expected in DATA.items():
        data = load(DOCS / path, expected)
        used.update(map(str, data.get('freesoundIds', [])))
        for field in ('freesoundUploaders', 'fsdUploaders'):
            authors.update(norm(name.removeprefix('freesound-user:')) for name in data.get(field, []))
        for row in data.get('clips', []):
            used.add(str(row['freesoundId']))
            authors.add(norm(row['username']))
            titles.add(norm(row.get('title')))
    for name, expected in {**EARLIER, 'rare': RARE}.items():
        data = json.loads((work / f'catalog-{name}/provenance.json').read_text())['items']
        verify(digest(data['test'] if name == 'rare' else data) == expected, 'Changed creator study')
        for rows in data.values():
            for row in rows:
                used.add(str(row['id']))
                authors.add(norm(row['username']))
                titles.add(norm(row['title']))
                prior.add(row['pcmSha256'])
    for name, expected in OTHER_PCM.items():
        data = load(work / f'catalog-{name}.json', expected)
        prior.update(row['pcmSha256'] for row in data['items'])
    names = snapshot_names(work, used | info.keys())
    authors.update(norm(names[key]) for key in used if key in names)
    return names, titles, prior


def file_info(path, keys, download):
    if download and not path.exists():
        files = {}
        url = f'https://huggingface.co/api/datasets/{REPO}/paths-info/{REVISION}'
        for i in range(0, len(keys), 200):
            paths = {'clips/dev/' + key + '.wav': key for key in keys[i:i + 200]}
            flags = [flag for remote in paths for flag in ('--data-urlencode', 'paths=' + remote)]
            rows = json.loads(subprocess.check_output([*CURL, '200000', *flags, url]))
            verify(len(paths) == len(rows) and {r['path'] for r in rows} == paths.keys(), 'Incomplete WAV listing')
            for row in rows:
                files[paths[row['path']]] = [row['size'], row['lfs']['oid']]
        verify(digest(files) == FILES, 'Different WAV metadata')
        write(path, files)
    files = json.loads(path.read_text())
    verify(digest(files) == FILES and files.keys() == set(keys), 'Unexpected WAV metadata or eligible pool')
    return files


def exclude(key, name, alias, title, used, authors, titles, reserved):
    if key in used:
        return 'prior clip'
    if norm(name) in authors:
        return 'prior uploader'
    if alias and (norm(alias) in authors or reserved(key, alias)):
        return 'prior or reserved alias'
    if not norm(title) or norm(title) in titles:
        return 'empty or repeated title'
    return None


def select(work, directory, download):
    dev, evaluation = [load(work / f'meta/{part}_clips_info_FSD50K.json', META[part]) for part in ('dev', 'eval')]
    meta = work / 'meta/dev.csv'
    verify(sha(meta.read_bytes()) == FSD_CSV['dev'], 'Different FSD50K metadata')
    with meta.open(newline='') as f:
        rows = list(csv.DictReader(f))
    classes = {r['fname']: set(r['labels'].split(',')) for r in rows if r['split'] == 'val'}
    previous, creators = exclusions(work)
    used, authors = set(previous), set(map(norm, creators))
    for row in load(work / 'transfer/items.json', TRANSFER)['items']:
        used.add(row['id'].partition(':')[2])
        authors.add(norm(row['artist'].removeprefix('freesound-user:')))
    reserved = reserved_rule()
    eligible = sorted(key for key in classes if key not in used and norm(dev[key]['uploader'])
                      and norm(dev[key]['uploader']) not in authors and not reserved(key, dev[key]['uploader'])
                      and dev[key]['license'] in LICENSES)
    sizes = file_info(directory / 'files.json', eligible, download)
    info = {**dev, **evaluation}
    names, titles, prior = history(work, info, used, authors)
    outside = evaluation.keys() | (dev.keys() - classes.keys())
    all_other = {norm(info[k]['uploader']) for k in outside} | {norm(names[k]) for k in outside if k in names}
    vocabulary(work)
    mapping = picker_keys(json.loads((work / 'catalog.json').read_text()))
    plan, dropped = [], {}
    for key in sorted(eligible, key=int):
        size, checksum = sizes[key]
        if size > MAX_BYTES:
            continue
        meta, alias = dev[key], names.get(key)
        name, title = meta['uploader'], meta['title']
        reason = exclude(key, name, alias, title, used, authors, titles, reserved)
        if reason:
            dropped[key] = reason
            continue
        titles.add(norm(title))
        present = set(label_tags(classes[key]))
        row = dict(id='fsd50k-dev:' + key, artist='freesound-user:' + norm(name),
                   labels={'cat:' + t: 'present' if t in present else 'absent' for tags in FSD50K.values() for t in tags})
        truth = fsd_labels(row, 'dev', classes, mapping)
        row['labels'] = {'cat:' + t.split(':', 1)[1]: value for t, value in truth.items()}
        strict = norm(name) not in all_other and (not alias or norm(alias) not in all_other)
        plan.append(dict(row, strict=strict, cropped=False, sourceBytes=size, sourceSha256=checksum,
                         uploader=name, title=title, licence=meta['license'], url=f'https://freesound.org/s/{key}/'))
    verify(digest([plan, dropped]) == PLAN, 'Changed short-clip selection')
    return plan, dropped, prior


def decode(source, row):
    verify(source.stat().st_size == row['sourceBytes'] and sha(source.read_bytes()) == row['sourceSha256'],
           'Different source WAV')
    with wave.open(str(source), 'rb') as f:
        frames = f.getnframes()
        verify(f.getparams()[:3] == (1, 2, RATE) and 0 < frames <= MAX_FRAMES, 'Unexpected WAV format or duration')
        data = f.readframes(frames)
    verify(len(data) == frames * 2, 'Incomplete PCM')
    return data


def collect(directory, plan, dropped, prior, download):
    import numpy as np
    import soundfile as sf

    rows, seen = [], set()
    for row in plan:
        key = row['id'].split(':')[1]
        source = directory / 'source' / (key + '.wav')
        if download and not source.exists():
            data = subprocess.check_output([*CURL, str(row['sourceBytes']), f'{BASE}/clips/dev/{key}.wav'])
            verify(sha(data) == row['sourceSha256'], 'Incorrect download')
            source.write_bytes(data)
        pcm = decode(source, row)
        checksum = sha(pcm)
        if checksum in prior or checksum in seen:
            dropped[key] = 'prior PCM' if checksum in prior else 'repeated PCM'
            continue
        seen.add(checksum)
        path = directory / 'audio' / (key + '.flac')
        if download and not path.exists():
            sf.write(path, np.frombuffer(pcm, dtype='<i2'), RATE, subtype='PCM_16')
        result = dict(row, seconds=len(pcm) / (RATE * 2), sha256=sha(path.read_bytes()), pcmSha256=checksum)
        verify_audio(path, result)
        rows.append(result)
    return rows


def summary(rows):
    counts = Counter(k[4:] for r in rows for k, v in r['labels'].items() if v)
    return dict(clips=len(rows), uploaders=len({r['artist'] for r in rows}), labelsWithPositives=len(counts),
                positiveTags=sum(counts.values()), primaryPositiveTags=sum(counts[t] for t in LABELS),
                negativesOnly=sum(not any(r['labels'].values()) for r in rows),
                licences=dict(Counter(r['licence'] for r in rows)), byLabel=dict(counts))


def run(work, download):
    directory = work / 'catalog-short'
    verify(not directory.resolve().is_relative_to(Path(__file__).resolve().parents[2]), 'Keep audio outside Git')
    if download:
        for sub in ('audio', 'source'):
            (directory / sub).mkdir(parents=True, exist_ok=True)
    plan, dropped, prior = select(work, directory, download)
    rows = collect(directory, plan, dropped, prior, download)
    fields = ('id', 'artist', 'labels', 'seconds', 'strict', 'cropped', 'sha256', 'pcmSha256')
    data = dict(items=[{k: r[k] for k in fields} for r in rows], tags=sorted({k[4:] for r in rows for k in r['labels']}))
    report = dict(summary(rows), strict=summary([r for r in rows if r['strict']]),
                  shortCandidates=len(rows) + len(dropped), dropped=dict(Counter(dropped.values())),
                  selectionSha256=PLAN, testSha256=TEST, metadataSha256=FILES, revision=REVISION)
    provenance = dict(report, items=rows, exclusions=dropped, source='https://huggingface.co/datasets/' + REPO)
    if download:
        write(directory / 'test.json', data)
        write(directory / 'coverage.json', report)
        write(directory / 'provenance.json', provenance)
        (directory / 'README.md').write_text('# Additional one-shots\n\n' + __doc__ + '''
provenance.json contains the creator, title, licence, URL and checksums for each recording.
Each FLAC keeps the entire original PCM, with no title or file metadata. The strict subgroup
also excludes creator names found in any dev-train or eval metadata, including known aliases.
The second command repeats all checks offline. Keep any later scores separate from selection.
''')
    verify(load(directory / 'test.json', TEST) == data
           and json.loads((directory / 'coverage.json').read_text()) == report
           and json.loads((directory / 'provenance.json').read_text()) == provenance, 'Inconsistent archived data')
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--download', action='store_true')
    print(json.dumps(run(**vars(parser.parse_args())), indent=2))
