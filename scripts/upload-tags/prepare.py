"""Select licensed FSD50K training clips for small CLAP classifiers.

Run with the tag-baseline metadata directory (dev.csv and both *_clips_info_FSD50K.json)
and a local work directory. Audio, titles, embeddings and attribution stay local.
"""
import argparse
import csv
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path

# build_set adds audio-model to sys.path. Restore it so imports of our
# adjacent train.py do not accidentally select the unrelated Torch trainer.
_original_path = sys.path[:]
try:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tag-baseline'))
    from build_set import REPO, REVISION, label_tags, reserved_rule
finally:
    sys.path[:] = _original_path

TARGETS = ['bird ambience', 'crowd ambience', 'foley', 'wind ambience',
           'vocal laugh', 'vocal breath', 'spoken phrase', 'snare']
# Competing sounds, including music, to prevent quiet notes or percussive hits
# being labelled as speech, birds or applause.
CONTRAST = ['voice', 'animal sound', 'water ambience', 'rain ambience', 'machine ambience',
            'clap', 'kick', 'cymbal', 'guitar', 'piano', 'percussion', 'whisper', 'vocal shout']
LICENSES = {'http://creativecommons.org/licenses/by/3.0/', 'http://creativecommons.org/publicdomain/zero/1.0/'}
SOURCE = f'https://huggingface.co/datasets/{REPO}'
SEED = 'upload-tags-v1'
MODEL = Path(__file__).resolve().parents[2] / 'public/sound-model'


def encoder():
    manifest = json.loads((MODEL / 'manifest.json').read_text())
    return {'id': manifest['repository'] + '@' + manifest['revision'],
            'sha256': manifest['sha256']['onnx/audio_model_quantized.onnx']}


def rank(value):
    return hashlib.sha256((SEED + '/' + value).encode()).hexdigest()


def target_labels(tags):
    # Keep the selection stable, but give the classifier the same answer as
    # MERGED_DJ_LABELS / eval-tag.ts. Breathing, sighs and gasps all show as breath.
    present = set(tags)
    if 'breath' in present or 'vocal gasp' in present:
        present.add('vocal breath')
    return {'cat:' + t: int(t in present) for t in TARGETS}


def select(rows, info, evaluation):
    reserved = reserved_rule()
    excluded = {v['uploader'].strip().casefold() for v in evaluation.values()}
    excluded.update(info[r['fname']]['uploader'].strip().casefold() for r in rows if r['split'] != 'train')
    pool = []
    for r in rows:
        clip_id = r['fname']
        m = info[clip_id]
        artist = m['uploader'].strip().casefold()
        if (r['split'] != 'train' or clip_id in evaluation or not artist or artist in excluded
                or m['license'] not in LICENSES or reserved(clip_id, m['uploader'])):
            continue
        pool.append((clip_id, m, label_tags(r['labels'].split(','))))
    pool.sort(key=lambda x: rank(x[0]))
    selected = {}
    counts = Counter()
    for label, limit in [(t, 260) for t in TARGETS] + [(t, 85) for t in CONTRAST] + [(None, 1100)]:
        per_artist = Counter()
        for clip_id, m, tags in pool:
            if counts[label] >= limit:
                break
            if clip_id in selected or (label is not None and label not in tags) or per_artist[m['uploader']] >= 6:
                continue
            selected[clip_id] = {'id': 'fsd50k-dev:' + clip_id, 'artist': 'freesound-user:' + m['uploader'],
                                 'labels': target_labels(tags), 'title': m.get('title', ''),
                                 'license': m['license'], 'url': 'https://freesound.org/s/' + clip_id + '/'}
            per_artist[m['uploader']] += 1
            counts.update(tags)
            if label is None:
                counts[None] += 1
    return list(selected.values())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('meta', type=Path)
    parser.add_argument('work', type=Path)
    args = parser.parse_args()
    info = json.loads((args.meta / 'dev_clips_info_FSD50K.json').read_text())
    evaluation = json.loads((args.meta / 'eval_clips_info_FSD50K.json').read_text())
    with (args.meta / 'dev.csv').open() as f:
        items = select(list(csv.DictReader(f)), info, evaluation)
    train = args.work / 'train'
    train.mkdir(exist_ok=True, parents=True)
    clips = [{'id': it['id'], 'path': str((args.work / 'audio' / (it['id'].split(':')[-1] + '.wav')).resolve())}
             for it in items]
    metadata = {'items': items, 'source': SOURCE, 'revision': REVISION, 'split': 'train',
                'seed': SEED, 'tags': TARGETS, 'encoder': encoder()}
    if (train / 'embeddings.jsonl').exists():
        # embed-clap.mjs resumes by id only. Do not mix features across runs.
        old = json.loads((train / 'items.json').read_text())
        if old.get('encoder') != metadata['encoder'] or old.get('revision') != REVISION:
            raise ValueError('Existing embeddings use a different or unknown model or dataset. Use a fresh work directory.')
    (train / 'items.json').write_text(json.dumps(metadata))
    (train / 'manifest.json').write_text(json.dumps({'clips': clips}))
    print(len(items), 'train clips,', len({i['artist'] for i in items}), 'uploaders')
    print({t: sum(i['labels']['cat:' + t] for i in items) for t in TARGETS})


if __name__ == '__main__':
    main()
