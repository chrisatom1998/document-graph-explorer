"""Supplemental direct listening on the same 54 recordings as the browser controls.

Reuse the first blind judgments of the 36 previously heard one-shots. The
remaining 18 clips are presented one at a time with the same fixed vocabulary.
This does not make API requests or change the mixed-recording decision rule.
"""
import argparse
import io
import json
import wave
from pathlib import Path

import numpy as np

from astra import HITS, MODEL, answer_bytes, check_lock, checked_answer, collect, digest, require_public, verify_agent_answers
from compare import PARTS, metrics
from compare_astra import count

MANIFEST = '9824ff339699403f4e3aa9ac191c12e80d08e13694e04a99d14bb8ab22ccfb96'


def playback(data):
    """Strip metadata, averaging the two stereo channels in the musical mixes."""
    with wave.open(io.BytesIO(data)) as src:
        rate, channels = src.getframerate(), src.getnchannels()
        if src.getsampwidth() != 2 or channels not in (1, 2) or rate not in (16000, 44100):
            raise ValueError('Unexpected WAV format')
        pcm = src.readframes(src.getnframes())
        if len(pcm) != src.getnframes() * 2 * channels:
            raise ValueError('Truncated WAV')
        if channels == 2:
            mono = np.frombuffer(pcm, '<i2').reshape(-1, 2).mean(axis=1)
            pcm = np.rint(mono).astype('<i2').tobytes()
        out = io.BytesIO()
        with wave.open(out, 'wb') as dst:
            dst.setparams((1, 2, rate, src.getnframes(), 'NONE', 'not compressed'))
            dst.writeframes(pcm)
        return out.getvalue()


def evaluate(work, prepare, output):
    root = work / 'browser-controls-set'
    manifest = json.loads((root / 'manifest.json').read_text())
    if digest(json.dumps(manifest, sort_keys=True, separators=(',', ':')).encode()) != MANIFEST:
        raise ValueError('Only the frozen browser control recordings may be used')
    keys = {k: k.split(':')[1] for k in manifest['labels']}
    if not set(keys.values()).issubset(HITS.labels):
        raise ValueError('Missing prompt label')
    lock = check_lock(work, HITS)
    require_public(lock, HITS)
    shots = {digest(i['uid'].encode()): i['uid'] for i in lock['clips'].values()}
    answers = {} if prepare else collect(work, lock, 'agents', HITS)
    remaining, items, seconds, tags = [], [], {}, {}
    for clip in manifest['clips']:
        uid = clip['id']
        data = (root / 'audio' / clip['file']).read_bytes()
        if digest(data) != clip['sha256']:
            raise ValueError('Changed control WAV')
        seconds[uid] = clip['seconds']
        labels = {'cat:' + keys[k]: v for k, v in clip['truth'].items() if v is not None}
        items.append(dict(id=uid, artist=clip['group'], labels=labels))
        source = shots.get(clip['provenance']['reference'].split('/')[-1])
        if source:
            if data != (work / 'audio' / (source.split(':')[1] + '.wav')).read_bytes():
                raise ValueError('A different one-shot was heard')
            if not prepare:
                tags[uid] = answers[source]
        else:
            remaining.append((uid, data))
    if len(remaining) != 18:
        raise ValueError('Changed one-shot overlap')
    blind = work / 'astra-browser'
    if prepare:
        blind.mkdir()
    heard, extra = {}, {}
    for part in range(3):
        folder = blind / f'blind-{part+1:02d}'
        rows = remaining[part::3]
        codes = [f'A{part+1:02d}{i+1:02d}' for i in range(len(rows))]
        files = {'prompt.txt': HITS.prompt.encode(), 'batches.json': json.dumps([[c] for c in codes]).encode()}
        if prepare:
            folder.mkdir()
        for i, (code, (uid, data)) in enumerate(zip(codes, rows, strict=True)):
            audio = playback(data)
            files[code + '.wav'] = audio
            heard[code] = digest(audio)
            if not prepare:
                response = (folder / f'batch-{i}.json').read_text()
                extra[code] = tags[uid] = sorted(checked_answer(response, [code], HITS)[code])
        for name, data in files.items():
            if prepare:
                (folder / name).write_bytes(data)
            elif (folder / name).read_bytes() != data:
                raise ValueError('Changed blind prompt, order or audio')
    if prepare:
        return
    extra_digest = verify_agent_answers('astra-browser', extra)
    scores = count(items, seconds, tags, keys, sparse=True)
    parts = {p: metrics([c[p] for c in scores['current'].values()]) for p in PARTS}
    result = dict(model=MODEL, source='agents', manifest=MANIFEST, clips=len(items), reusedOneShots=36,
                  promptSha256=digest(HITS.prompt.encode()), recordingsSha256=digest(json.dumps(heard).encode()),
                  hitAnswersSha256=digest(answer_bytes(answers)), supplementalAnswersSha256=extra_digest,
                  predictionsSha256=digest(answer_bytes(tags)), parts=parts)
    output.mkdir(parents=True, exist_ok=True)
    (output / 'astra-browser-controls.json').write_text(json.dumps(result, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('action', choices=['prepare', 'score'])
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    evaluate(args.work, args.action == 'prepare', args.output or args.work / 'reports')
