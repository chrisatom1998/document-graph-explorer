"""Download reproducible local FSD50K splits for upload tag evaluation.

By default prepare both evaluation and tuning sets, including the original
title for the separate filename-hint check. --train-only downloads the
independently selected dev-training manifest from prepare.py. No upload.
"""
import argparse
import concurrent.futures
import json
import subprocess
import sys
import wave
from pathlib import Path

BASELINE = Path(__file__).resolve().parents[1] / 'tag-baseline'
# build_set also prepends scripts/audio-model, which has its own train.py.
# Avoid shadowing the upload classifiers when importing multiple helpers.
original_path = sys.path[:]
try:
    sys.path.insert(0, str(BASELINE))
    from build_set import REPO, REVISION
finally:
    sys.path[:] = original_path

BASE = f'https://huggingface.co/datasets/{REPO}/resolve/{REVISION}'


def fetch(remote, local):
    if local.is_file() and local.stat().st_size:
        return
    temp = local.with_suffix(local.suffix + '.part')
    subprocess.run(['curl', '-fsSL', '--retry', '4', '--max-time', '180', '-o', str(temp),
                    BASE + '/' + remote], check=True)
    temp.replace(local)


def make_sets(work):
    meta = work / 'meta'
    meta.mkdir(parents=True, exist_ok=True)
    for name, part in [('eval', 'eval'), ('tune', 'dev')]:
        fetch(f'labels/{part}.csv', meta / f'{part}.csv')
        info = f'{part}_clips_info_FSD50K.json'
        fetch('metadata/' + info, meta / info)
        options = ['--per-tag', '45', '--negatives', '450'] if name == 'eval' else [
            '--per-tag', '55', '--negatives', '550', '--split', 'dev-val',
            '--exclude', str(work / 'eval/manifest.csv')]
        subprocess.run([sys.executable, str(BASELINE / 'build_set.py'), str(meta), str(work / name),
                        *options], check=True)
        source = json.loads((meta / info).read_text())
        data = json.loads((work / name / 'items.json').read_text())
        for item in data['items']:
            item['name'] = source[item['id'].split(':')[-1]]['title']
        (work / name / (name + '.json')).write_text(json.dumps(data))


def verify_splits(work, sets):
    seen_ids, seen_uploaders = set(), set()
    for name in sets:
        data = json.loads((work / name / 'items.json').read_text())
        if data['revision'] != REVISION:
            raise ValueError(f'{name}: wrong data revision')
        ids = {row['id'].split(':')[-1] for row in data['items']}
        uploaders = {row['artist'] for row in data['items']}
        if not ids or len(ids) != len(data['items']) or ids & seen_ids or uploaders & seen_uploaders:
            raise ValueError(f'{name}: empty set, duplicate clip, or shared uploader')
        seen_ids.update(ids)
        seen_uploaders.update(uploaders)


def download(work, name):
    items = json.loads((work / name / 'items.json').read_text())['items']
    part = 'eval' if name == 'eval' else 'dev'

    def get(item):
        prefix, key = item['id'].split(':')
        if prefix != 'fsd50k-' + part or not key.isdigit():
            raise ValueError('Invalid FSD50K clip ID')
        path = work / 'audio' / (key + '.wav')
        fetch(f'clips/{part}/{key}.wav', path)
        with wave.open(str(path)) as f:
            if not f.getnframes() or f.getparams()[:3] != (1, 2, 44100):
                raise ValueError(f'Unexpected WAV format for {key}')

    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        for i, _ in enumerate(pool.map(get, items), 1):
            if i % 100 == 0 or i == len(items):
                print(name, i, '/', len(items), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--train-only', action='store_true')
    args = parser.parse_args()
    if not args.train_only:
        make_sets(args.work)
    verify_splits(args.work, ['tune', 'eval'] + (['train'] if args.train_only else []))
    (args.work / 'audio').mkdir(exist_ok=True, parents=True)
    for name in ['train'] if args.train_only else ['tune', 'eval']:
        download(args.work, name)
