"""Prepare and seal blind listening for all selectable DJ tags.

Each session gets only the prompt, anonymous WAV files and batch codes. No
provider calls. A valid empty list is evidence. A missing answer fails the run.
"""
import argparse
import io
import json
import os
import re
import shutil
import subprocess
import wave
from pathlib import Path

from astra import (BATCH_SIZE, DEVELOPMENT, HITS, MAX_CLIPS, MAX_SECONDS, MIXED,
                   MODEL, MUSIC, TRANSFER, digest, playback, unique_fields)
from verify_astra import require

PROMPT = '94162d6415fb2f16acc76d2df9860f09aaa89066028894c2814a8b30c15f1c59'
REFERENCES = '93aac29d1683298baa7b7ece04a49af2e61f1f74ff5f8f6c2b24e2749d9e3622'
REPEATS = {'tune': DEVELOPMENT, 'eval': MIXED, 'transfer': TRANSFER, 'music': MUSIC, 'hits': HITS}
WAV = {'notes': ('test-note',), 'dev-notes': ('valid-note',), 'dev-hits': ('valid-hit', 'valid-drums'),
       'dev-solo': ('valid-solo',)}
FLAC = {name + '-' + split: (name, split) for split in ('dev', 'test')
        for name in ('freesound', 'extra', 'synthetic')}
FLAC['orchestra-test'] = ('orchestra', 'test')
FLAC['rare-test'] = ('rare', 'test')
FLAC['short-test'] = ('short', 'test')
FLAC['percussion-test'] = ('percussion', 'test')
FLAC['strings-test'] = ('strings', 'test')
FLAC['winds-test'] = ('winds', 'test')
FLAC['melodies-test'] = ('melodies', 'test')
FLAC['keys-test'] = ('keys', 'test')
FLAC['voices-test'] = ('voices', 'test')
FLAC['media-test'] = ('media', 'test')
FLAC['solos-test'] = ('solos', 'test')
FLAC['hits-test'] = ('hits', 'test')
FLAC['ensemble-test'] = ('ensemble', 'test')
FLAC['pedals-test'] = ('pedals', 'test')
FLAC['producer-test'] = ('producer', 'test')
SETS = [*REPEATS, *WAV, *FLAC]
# Keep later, targeted tests out of the frozen catalog totals.
SEPARATE = {'hats-test': ('hats', 'test'), 'metal-test': ('metal', 'test'), 'water-test': ('water', 'test')}
SYNTHETIC = {'dev': '83ada1b7fa269b3fa4fc1e6047c5cd7da3fa3477e1985b2dbd100b9ac4121deb',
             'test': '66faab16577ab52f441b7506dcebb545146b6980134a33168ddd789b52677be4'}


def load(path, expected=None):
    raw = path.read_bytes()
    require(expected is None or digest(raw) == expected, f'Unexpected digest for {path}')
    return json.loads(raw, object_pairs_hook=unique_fields)


def canonical(obj):
    return (json.dumps(obj, sort_keys=True, separators=(',', ':'), allow_nan=False) + '\n').encode()


def prompt_labels(prompt):
    require(digest(prompt) == PROMPT, 'Changed catalog prompt')
    labels = [line.split(' | ', 1)[0] for line in prompt.decode().splitlines() if ' | ' in line]
    require(len(labels) == len(set(labels)) == 172, 'Expected 172 unique tag IDs')
    return labels


def anonymous(data, rate):
    require(0 < len(data) <= 2 * rate * 30 and len(data) % 2 == 0, 'Invalid PCM size for listening')
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as out:
        out.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        out.writeframes(data)
    return buffer.getvalue()


def parts(records):
    groups = []
    for code, r in records.items():
        require(0 < r['seconds'] <= 30, 'Ineligible duration')
        if not groups or len(groups[-1]) >= MAX_CLIPS or sum(records[k]['seconds'] for k in groups[-1]) + r['seconds'] > MAX_SECONDS:
            groups.append([])
        groups[-1].append(code)
    return groups


def batch_codes(codes):
    return [codes[i:i + BATCH_SIZE] for i in range(0, len(codes), BATCH_SIZE)]


def references(work):
    rows = load(work / 'catalog-references/items.json', REFERENCES)
    return {r['id']: r for r in rows if not r['localOnly']}


def inputs(work, cohort):
    """Keep the same audio and presentation order as the narrower tests."""
    if cohort in REPEATS:
        allowed = references(work)
        task = REPEATS[cohort]
        root = work / task.folder
        prior = load(root / 'lock.json', task.sha256)
        rate = task.rate
        records, files = {}, {}
        for number, group in enumerate(prior['parts'], 1):
            for code in group:
                row = prior['clips'][code]
                require(row['uid'] in allowed, 'Non-public or unrecognized input')
                path = root / f'blind-{number:02}' / (code + '.wav')
                require(digest(path.read_bytes()) == row['sha256'], 'Changed anonymous WAV')
                if row['seconds'] < .1:
                    padded = path.parent / 'playback' / path.name
                    require(playback(path.read_bytes(), task) == padded.read_bytes(), 'Unexpected playback padding')
                    path = padded
                records[code] = dict(row, dataset=allowed[row['uid']]['dataset'], rate=rate,
                                     playback=digest(path.read_bytes()))
                files[code] = path
        return records, files, prior['parts']

    if cohort in WAV:
        rows = [r for r in references(work).values() if r['dataset'] in WAV[cohort]]
        directory = work
        extension = '.wav'
    else:
        name, split = SEPARATE[cohort] if cohort in SEPARATE else FLAC[cohort]
        directory = work / ('catalog-' + name)
        rows = load(directory / (split + '.json'), SYNTHETIC[split] if name == 'synthetic' else None)['items']
        for row in rows:
            row['dataset'] = cohort
        extension = '.flac'

    records, files = {}, {}
    rows.sort(key=lambda r: digest(('catalog-audio-v1|' + r['id']).encode()))
    for i, row in enumerate(rows, 1):
        uid = row['id']
        require(re.fullmatch('[a-z0-9-]+:[a-zA-Z0-9_-]+', uid), 'Noncanonical ID')
        path = directory / 'audio' / (uid.partition(':')[2] + extension)
        source = digest(path.read_bytes())
        require(row.get('sha256', source) == source, 'Changed input audio')
        if extension == '.flac':
            import soundfile
            with soundfile.SoundFile(path) as f:
                require((f.channels, f.samplerate, f.subtype) == (1, 44100, 'PCM_16'), 'Unexpected FLAC encoding')
                rate = f.samplerate
                data = f.read(dtype='int16').astype('<i2', copy=False).tobytes()
            require(row['pcmSha256'] == digest(data), 'Changed FLAC PCM')
        else:
            import soundfile
            info = soundfile.info(path)
            rate = info.samplerate
            require(info.channels in (1, 2) and rate in (16000, 44100, 48000), 'Unexpected WAV encoding')
            if info.channels == 1 and info.subtype == 'PCM_16':
                with wave.open(str(path)) as f:
                    data = f.readframes(f.getnframes())
            else:
                data = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-threads', '1', '-i', str(path),
                                                '-ac', '1', '-f', 's16le', 'pipe:1'])
            require(len(data) == info.frames * 2, 'Wrong decoded frame count')
        seconds = len(data) / (2 * rate)
        require(abs(seconds - row.get('seconds', seconds)) < .001, 'Wrong recording duration')
        audio = anonymous(data, rate)
        code = f'A{i:04}'
        delivered = anonymous(data.ljust(rate // 2, b'\0'), rate) if seconds < .1 else audio
        records[code] = dict(uid=uid, dataset=row['dataset'], seconds=seconds, rate=rate,
                             source=source, sha256=digest(audio), playback=digest(delivered))
        files[code] = delivered
    return records, files, parts(records)


def prepare(work, cohort):
    root = work / 'catalog-listening' / cohort
    require(not root.exists(), 'Use a fresh output directory')
    prompt = (work / 'catalog-prompt.txt').read_bytes()
    labels = prompt_labels(prompt)
    require([l['label'] for l in load(work / 'catalog.json')['labels']] == labels, 'Changed DJ vocabulary')
    records, files, groups = inputs(work, cohort)
    require(records and len({r['uid'] for r in records.values()}) == len(records), 'Empty or duplicate recording IDs')
    require([c for group in groups for c in group] == list(records), 'Missing or repeated listening code')
    lock = dict(model=MODEL, effort='medium', cohort=cohort, prompt=PROMPT, batchSize=BATCH_SIZE, clips=records, parts=groups)
    for i, group in enumerate(groups, 1):
        folder = root / f'blind-{i:02}'
        folder.mkdir(parents=True)
        (folder / 'prompt.txt').write_bytes(prompt)
        (folder / 'batches.json').write_bytes(canonical(batch_codes(group)))
        for code in group:
            output = folder / (code + '.wav')
            if isinstance(files[code], bytes):
                output.write_bytes(files[code])
            else:
                try:
                    os.link(files[code], output)
                except OSError:
                    shutil.copyfile(files[code], output)
    (root / 'lock.json').write_bytes(canonical(lock))
    return dict(clips=len(records), groups=len(groups), lockSha256=digest(canonical(lock)),
                batches=sum(len(batch_codes(group)) for group in groups))


def validate_batch(batch, codes, labels):
    require(isinstance(batch, dict) and set(batch) == set(codes), 'Wrong recording codes')
    for values in batch.values():
        require(isinstance(values, list) and all(isinstance(v, str) and v in labels for v in values)
                and len(set(values)) == len(values), 'Invalid, duplicate or noncatalog tag')


def seal(work, cohort, expected):
    root = work / 'catalog-listening' / cohort
    lock = load(root / 'lock.json', expected)
    require((lock['model'], lock['effort'], lock['cohort'], lock['prompt'], lock['batchSize']) ==
            (MODEL, 'medium', cohort, PROMPT, BATCH_SIZE), 'Wrong listening protocol')
    require([c for group in lock['parts'] for c in group] == list(lock['clips']), 'Incomplete recording set')
    results = {}
    for i, group in enumerate(lock['parts'], 1):
        folder = root / f'blind-{i:02}'
        labels = set(prompt_labels((folder / 'prompt.txt').read_bytes()))
        batches = batch_codes(group)
        require(load(folder / 'batches.json') == batches, 'Changed batches')
        require(len(list(folder.glob('batch-*.json'))) == len(batches), 'Incomplete listening session')
        for j, codes in enumerate(batches):
            batch = load(folder / f'batch-{j}.json')
            validate_batch(batch, codes, labels)
            for code, values in batch.items():
                row = lock['clips'][code]
                require(digest((folder / (code + '.wav')).read_bytes()) == row['playback'], 'Changed listening audio')
                require(row['uid'] not in results, 'Repeated answer')
                results[row['uid']] = sorted(values)
    output = root / 'answers.json'
    encoded = canonical(results)
    require(not output.exists() or output.read_bytes() == encoded, 'Sealed decisions changed')
    output.write_bytes(encoded)
    return dict(clips=len(results), answersSha256=digest(encoded))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('action', choices=('prepare', 'seal'))
    parser.add_argument('cohort', choices=[*SETS, *SEPARATE])
    parser.add_argument('--lock', help='Pinned task digest, required for seal')
    args = parser.parse_args()
    if args.action == 'seal':
        require(bool(args.lock), 'Supply the prior task digest')
        summary = seal(args.work, args.cohort, args.lock)
    else:
        summary = prepare(args.work, args.cohort)
    print(json.dumps(summary, indent=2))
