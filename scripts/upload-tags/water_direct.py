"""Replay a second prompt on two pre-existing anonymous listening sets.

Use --prepare once, then have new blind listeners save batch-N.json in each
part. Run without flags to verify each clip and compute the answer digests.
"""
import argparse
import json
from pathlib import Path

from astra import PROMPT, checked_answer, digest
from catalog_listen import batch_codes, canonical, load
from verify_astra import require

DIRECT_PROMPT = 'df6956cdd8a34a2cdbfdd5da7e202905165bf54f7c84d9ffd3d476f9a77076d4'
TASKS = {
    'water-test': 'b8b4372bca0b33ab1000376ad7a3322671f91b5a1c84b95a820c84e191991ad0',
    'short-test': '5a60bfa78ae8ca00b94ae5a906d165cc0404fea060a358c8910ee2cc064ccdee',
}


def direct(work, cohort, *, prepare=False):
    require(digest(PROMPT.encode()) == DIRECT_PROMPT, 'Different direct prompt')
    source = work / 'catalog-listening' / cohort
    root = work / 'water-direct' / cohort
    lock = load(source / 'lock.json', TASKS[cohort])
    results = {}
    for i, group in enumerate(lock['parts'], 1):
        folder = root / f'blind-{i:02}'
        batches = batch_codes(group)
        if prepare:
            folder.mkdir(parents=True)
            (folder / 'prompt.txt').write_bytes(PROMPT.encode())
            (folder / 'batches.json').write_bytes(canonical(batches))
        require((folder / 'prompt.txt').read_bytes() == PROMPT.encode()
                and load(folder / 'batches.json') == batches, 'Changed prompt or batches')
        if not prepare:
            require(len(list(folder.glob('batch-*.json'))) == len(batches), 'Incomplete answers')
        for j, codes in enumerate(batches):
            if not prepare:
                answer = checked_answer((folder / f'batch-{j}.json').read_bytes(), codes)
            for code in codes:
                row = lock['clips'][code]
                wav = folder / (code + '.wav')
                if prepare:
                    wav.write_bytes((source / folder.name / wav.name).read_bytes())
                require(0 < row['seconds'] <= 2.25 and row['rate'] == 44100
                        and digest(wav.read_bytes()) == row['playback'] == row['sha256'],
                        'Different recording or duration')
                require(row['uid'] not in results, 'Repeated answer')
                results[row['uid']] = None if prepare else sorted(answer[code])
    require(len(results) == len(lock['clips']), 'Missing recordings')
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    print(json.dumps({name: digest(canonical(direct(args.work, name, prepare=args.prepare)))
                      for name in TASKS}, indent=2))
