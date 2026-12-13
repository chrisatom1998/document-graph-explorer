"""Rebuild the selected release files in a staging directory.

Use the original public/sound-model directory from 0470ead as BASE. Reuses
completed fits only. Nothing is downloaded, trained or published here.
"""
import argparse
import hashlib
import json
from pathlib import Path

LEARNED = 'd5ced61748e4571be9b10a12ce747e03aa2c5d146567b096c3128a9ccee70b11'
SHORT = '403ecf67e2daedbc461c05ffc9e41c5e343b931c1db3f4fbac0f9415ec5aa351'
ONE_SHOTS = {'synthesizer', 'saxophone', 'clarinet', 'cello', 'bassoon', 'mallet instrument', 'piano'}
SELECTION = Path(__file__).with_name('selection.json')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def candidates(folder, base, encoder):
    evidence = json.loads((folder / 'provenance.json').read_text())
    path = folder / 'candidates.json'
    if (sha(path) != evidence['candidatesSha256'] or evidence['baseSha256'] != base
            or evidence['encoder']['sha256'] != encoder):
        raise ValueError(f'Classifier inputs or outputs changed in {folder}')
    return json.loads(path.read_text())


def select(model, pool, labels, *, keep_songs=False, maybe=()):
    current = {h['label']: h for h in model['heads']}
    if len(current) != len(model['heads']) or len(set(labels)) != len(labels):
        raise ValueError('Duplicate classifier name')
    remaining = set(labels)
    if len(set(maybe)) != len(maybe) or not set(maybe) <= remaining:
        raise ValueError('Expected distinct maybe names among the selected classifiers')
    for head in pool:
        label = head['label']
        if label not in labels:
            continue
        if label not in remaining:
            raise ValueError(f'Ambiguous trained classifier for {label}')
        remaining.remove(label)
        previous = current.get(label)
        if previous and previous['group'] != head['group']:
            raise ValueError(f'Changed group for {label}')
        if label in maybe:
            head = {**head, 'maybe': True}
        current[label] = {**head, 'longTrack': previous} if keep_songs else head
    if remaining:
        raise ValueError(f'Missing trained classifiers for {sorted(remaining)}')
    revision = '+upload-release-2026-12-13' if maybe else '+upload-heads-2026-12-13'
    return {**model, 'heads': list(current.values()), 'revision': model['revision'] + revision}


def add_foley(learned, pool):
    """Keep existing relative-similarity heads unchanged when adding a bounded bank."""
    previous = learned['neighbours']
    if len(pool) != 1 or pool[0]['label'] != 'foley' or pool[0]['group'] != 'source':
        raise ValueError('Expected the approved foley centroid classifier')
    if any(h['label'] == 'foley' for h in [*learned['heads'], *previous['heads']]):
        raise ValueError('Duplicate foley classifier')
    return {**learned, 'neighbours': {**previous, 'heads': [*previous['heads'], *pool]}}


def assemble(work, base, output, selection):
    manifest = json.loads((base / 'manifest.json').read_text())
    hashes = manifest['sha256']
    for name, expected in [('learned.json', LEARNED), ('short-clip.json', SHORT)]:
        if sha(base / name) != expected or hashes[name] != expected:
            raise ValueError(f'Use the original 0470ead version of {name}')
    encoder = hashes['onnx/audio_model_quantized.onnx']
    learned = json.loads((base / 'learned.json').read_text())
    short = json.loads((base / 'short-clip.json').read_text())
    original = {h['label'] for h in learned['heads'] + short['heads']}
    for head in learned['heads']:
        if head['label'] in ONE_SHOTS:
            head['oneShot'] = True
    learned['revision'] += '+upload-one-shots-2026-12-13'
    if selection is not None:
        pool = [h for name in ['train', 'train/secondary', 'train/extended']
                for h in candidates(work / name, LEARNED, encoder)]
        if 'synthesizer' in selection['learned']:
            pool.extend(candidates(work / 'train-phrases', LEARNED, encoder))
        learned = select(learned, pool, selection['learned'], keep_songs=True, maybe=selection.get('maybe', ()))
        if selection['short']:
            short = select(short, candidates(work / 'train-notes', SHORT, encoder), selection['short'])
        if selection.get('centroids'):
            if selection['centroids'] != ['foley']:
                raise ValueError('Unknown centroid selection')
            learned = add_foley(learned, candidates(work / 'train-foley', LEARNED, encoder))
    output.mkdir(exist_ok=True, parents=True)
    for name, data in [('learned.json', learned), ('short-clip.json', short)]:
        path = output / name
        if name == 'short-clip.json' and (selection is None or not selection['short']):
            path.write_bytes((base / name).read_bytes())
        else:
            path.write_text(json.dumps(data, separators=(',', ':'), ensure_ascii=False, allow_nan=False) + '\n')
        hashes[name] = sha(path)
        print(name, hashes[name])
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    centroids = {h['label']: h['throughSeconds'] for h in learned['neighbours']['heads'] if 'centroidK' in h}
    labels = sorted({h['label'] for h in learned['heads'] + short['heads']} | centroids.keys())
    (output / 'calibratedLabels.json').write_text(json.dumps(labels, indent=0) + '\n')
    # Do not disable the unverified prompt on a song merely because
    # the label gained a calibrated sample or one-shot classifier.
    limits = {} if selection is None else {
        label: centroids.get(label, 60 if label in selection['learned'] else 2.25)
        for label in labels if label not in original
    }
    (output / 'sampleOnlyCalibration.json').write_text(json.dumps(limits, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['work', 'base', 'output']:
        parser.add_argument(name, type=Path)
    parser.add_argument('--phase4', action='store_true', help='only the existing classifiers with new one-shot eligibility')
    parser.add_argument('--selection', type=Path, default=SELECTION)
    args = parser.parse_args()
    if args.output.resolve() == args.base.resolve():
        parser.error('Choose a staging directory separate from the baseline')
    assemble(args.work, args.base, args.output, None if args.phase4 else json.loads(args.selection.read_text()))
