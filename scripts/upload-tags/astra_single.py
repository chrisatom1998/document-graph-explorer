"""Check sensitivity to the app's one-recording format on the 36 browser clips.

One independent listener per folder. Never mix these repeated observations
into the selection benchmark. Only the aggregate browser report is public.
"""
import argparse
import json
from pathlib import Path

from astra import PROMPT, anonymous_wav, answer_bytes, checked_answer, digest, unique_fields

MANIFEST = '438a89b34de85f68b7bb0d3e665c589cebe34c0dbb39a09692b84eb1aa45e701'
CODE = 'A0001'


def run(work, prepare=False):
    root = work / 'browser-set'
    manifest = json.loads((root / 'manifest.json').read_text(), object_pairs_hook=unique_fields)
    if digest(json.dumps(manifest, sort_keys=True, separators=(',', ':')).encode()) != MANIFEST:
        raise ValueError('Expected the frozen mixed browser manifest')
    job = work / 'astra-single'
    if prepare:
        job.mkdir()
    inputs, answers = {}, {}
    for i, clip in enumerate(manifest['clips'], start=1):
        folder = job / f'blind-{i:02d}'
        uid = clip['provenance']['reference'].split()[-1]
        original = root / 'audio' / clip['file']
        if digest(original.read_bytes()) != clip['sha256']:
            raise ValueError('Changed browser audio')
        wav, _ = anonymous_wav(original)
        inputs[folder.name] = [uid, digest(wav), digest(PROMPT.encode()), CODE]
        files = {'prompt.txt': PROMPT.encode(), CODE + '.wav': wav}
        if prepare:
            folder.mkdir()
            for name, data in files.items():
                (folder / name).write_bytes(data)
        else:
            if any((folder / n).read_bytes() != b for n, b in files.items()):
                raise ValueError('Changed prompt or listening audio')
            reply = checked_answer((folder / 'answer.json').read_text(), [CODE])
            answers[uid] = sorted(reply[CODE])
    print('individual prompts and audio', digest(answer_bytes(inputs)))
    if not prepare:
        if len(answers) != 36:
            raise ValueError('Expected 36 independent answers')
        data = answer_bytes(answers)
        print('answers', digest(data))
        with (job / 'agents-predictions.json').open('xb') as stream:
            stream.write(data)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('action', choices=['prepare', 'seal'])
    args = parser.parse_args()
    run(args.work, args.action == 'prepare')
