"""Freeze a diagnostic browser panel for drums and sirens from the original FSD50K evaluation.

Run python scripts/upload-tags/focused_browser.py WORK after preparing browser-set
and the blind listening inputs. No model outputs enter selection. This is an
enriched sample of existing recordings, never a new holdout or tuning set.
"""
import argparse
import json
import subprocess
import tempfile
from pathlib import Path

from astra import LABELS, anonymous_wav, check_lock, digest, require_public, unique_fields
from compare_astra import annotation_identity, truth
from verify_astra import ANNOTATIONS, require

SEED = 'upload-browser-drums-siren-v1'
MIXED_MANIFEST = '438a89b34de85f68b7bb0d3e665c589cebe34c0dbb39a09692b84eb1aa45e701'
FOCUSED_MANIFEST = '4241d4ece27ef63b14c87242966290b3c09ccb1807684e85b115c4ded807d428'
PREPARE = Path(__file__).resolve().parents[1] / 'benchmarks/prepare.mjs'


def rank(row, stage):
    return digest(f"{SEED}|{stage}|{row['id']}".encode())


def group(row):
    return digest(row['artist'].encode())


def select(items, excluded_ids, prior_groups):
    """Include every siren. For the other two strata take one recording per new uploader."""
    require(len({r['id'] for r in items}) == len(items), 'Duplicate recording ID')
    sirens, drums, neither = [], [], []
    for r in items:
        siren, drum = (r['labels']['cat:' + label] == 'present' for label in ('siren', 'drums'))
        if siren:
            require(not drum and r['id'] not in excluded_ids, 'Overlapping siren')
            sirens.append(r)
        elif r['id'] not in excluded_ids:
            (drums if drum else neither).append(r)
    require(len(sirens) == 20, 'Expected all 20 sirens')
    seen = prior_groups | {group(r) for r in sirens}
    chosen = list(sirens)
    for pool, size in [(drums, 20), (neither, 40)]:
        for row in sorted(pool, key=lambda r: rank(r, 'select')):
            if group(row) in seen:
                continue
            chosen.append(row)
            seen.add(group(row))
            size -= 1
            if not size:
                break
        require(size == 0, 'Insufficient disjoint uploaders')
    return sorted(chosen, key=lambda r: rank(r, 'order'))


def read_manifest(folder, expected):
    manifest = json.loads((folder / 'manifest.json').read_text(), object_pairs_hook=unique_fields)
    signature = digest(json.dumps(manifest, sort_keys=True, separators=(',', ':')).encode())
    require(signature == (folder / 'manifest.sha256').read_text().strip() == expected,
            'Unexpected browser manifest')
    return manifest


def inventory(work):
    mixed = read_manifest(work / 'browser-set', MIXED_MANIFEST)
    labels = mixed['labels']
    keys = {k: k.split(':', 1)[1] for k in labels}
    data = json.loads((work / 'eval/eval.json').read_text(), object_pairs_hook=unique_fields)
    require(len(keys) == len(LABELS) and set(keys.values()) == set(LABELS)
            and annotation_identity(data['items'], keys) == ANNOTATIONS, 'Different label mapping or references')
    lock = check_lock(work)
    require_public(lock)
    audio = {entry['uid']: entry['sha256'] for entry in lock['clips'].values()}
    previous = {c['provenance']['reference'].split()[-1] for c in mixed['clips']}
    groups = {c['group'] for c in mixed['clips']}
    seen = {audio[uid] for uid in previous}
    clips = []
    for row in select(data['items'], previous, groups):
        uid = row['id']
        stem = uid.split(':')[1]
        path = work / 'audio' / (stem + '.wav')
        sha = digest(anonymous_wav(path)[0])
        require(sha == audio[uid] and sha not in seen, 'Changed or repeated audio')
        seen.add(sha)
        present = truth(row)
        clips.append(dict(id='tg-' + digest(stem.encode())[:10], group=group(row), split='test',
                          kind='sample', path=str(path.resolve()), truth={k: int(v in present) for k, v in keys.items()},
                          provenance=dict(type='published-annotation', reference=f"{data['source']}@{data['revision']} {uid}")))
    return dict(labels=labels, clips=clips)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--output', type=Path, help='New directory, defaults to WORK/browser-focused-set')
    args = parser.parse_args()
    output = args.output or args.work / 'browser-focused-set'
    require(not output.exists(), 'Use a new directory to preserve existing data')
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp) / 'inventory.json'
        path.write_text(json.dumps(inventory(args.work)))
        subprocess.run(['node', PREPARE, path, output], check=True)
    read_manifest(output, FOCUSED_MANIFEST)
