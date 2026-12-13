"""Collect a deterministic real-music control from MUSDB18 test (research use only).
Labels come from the energy of the aligned drum and vocal stems. The browser
only receives the mix. The separate songs-minus controls take out one stem
at a time to expose false positives. These are proxies subject to bleed,
and paired variants, not new independent tracks. No music is redistributed.
Requires curl and FFmpeg.
"""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path
from urllib.parse import quote

import numpy as np

REPO = 'artemisweb/MUSDB18'
REVISION = '8b5c9fa0cdcdf0058e2c8bb347fdff1db45ce0c7'
TAGS = ['drums', 'voice']
# Only the drum and vocal stems of a recording. A negative control for
# extra bass and background labels on music in the 30–60 s range.
ABSENT = ['bass guitar', 'synth bass', 'wind ambience', 'rain ambience',
          'machine ambience', 'foley', 'environmental sound', 'bird ambience']


def stem_controls(work):
    out = work / 'songs-stems'
    out.mkdir(exist_ok=True)
    items = []
    songs = json.loads((work / 'songs/songs.json').read_text())['items']
    for i, track in enumerate(songs):
        uid = track['id'].split(':')[-1]
        source = work / 'songs' / (uid + '.mp4')
        dst = work / 'audio' / (uid + '-stems.wav')
        seconds = [35, 45, 60][i % 3]
        subprocess.run(['ffmpeg', '-nostdin', '-y', '-loglevel', 'error', '-ss', '15', '-i', str(source),
                        '-t', str(seconds), '-filter_complex', '[0:a:1][0:a:4]amix=inputs=2:normalize=1[out]',
                        '-map', '[out]', str(dst)], check=True)
        items.append({'id': track['id'] + '-stems', 'artist': track['artist'],
                      'labels': {'cat:' + t: 0 for t in ABSENT}})
    (out / 'songs-stems.json').write_text(json.dumps({'tags': ABSENT, 'items': items}))



def build(work):
    catalog = json.loads(subprocess.check_output(['curl', '-fsSL', '--retry', '3',
                         f'https://huggingface.co/api/datasets/{REPO}/revision/{REVISION}']))
    tracks = sorted([r['rfilename'] for r in catalog['siblings'] if r['rfilename'].startswith('test/')
                     and r['rfilename'].endswith('.stem.mp4')], key=lambda s: hashlib.sha256(s.encode()).digest())
    assert len(tracks) == 50
    out = work / 'songs'
    out.mkdir(parents=True, exist_ok=True)
    (work / 'audio').mkdir(exist_ok=True)
    items, controls = [], []
    minus = work / 'songs-minus'
    minus.mkdir(exist_ok=True)
    for i, name in enumerate(tracks[:20]):
        uid = f'musdb-{i:02d}'
        source = out / (uid + '.mp4')
        if not source.exists():
            url = f'https://huggingface.co/datasets/{REPO}/resolve/{REVISION}/{quote(name)}'
            subprocess.run(['curl', '-fsSL', '--retry', '3', '-o', str(source) + '.part', url], check=True)
            Path(str(source) + '.part').rename(source)
        # Identical region in each stem and in the main mix, starting after the intro.
        cmd = ['ffmpeg', '-nostdin', '-y', '-loglevel', 'error', '-ss', '15', '-i', str(source), '-t', '75']
        subprocess.run([*cmd, '-map', '0:a:0', str(work / 'audio' / (uid + '.wav'))], check=True)
        labels = {}
        for tag, index in zip(TAGS, [1, 4]):
            pcm = subprocess.check_output([*cmd, '-map', '0:a:' + str(index), '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'])
            rms = np.sqrt(np.mean(np.frombuffer(pcm, dtype='<f4') ** 2))
            if rms > .001 or rms < .00001:
                labels['cat:' + tag] = int(rms > .001)
        items.append({'id': 'musdb:' + uid, 'artist': name.split(' - ')[0], 'labels': labels})
        # Use the same source interval. FFmpeg's normalized mix keeps peaks in range.
        for tag, stems in [('drums', [2, 3, 4]), ('voice', [1, 2, 3])]:
            variant = uid + '-no-' + tag
            inputs = ''.join(f'[0:a:{s}]' for s in stems)
            subprocess.run([*cmd, '-filter_complex', inputs + 'amix=inputs=3:normalize=1[out]',
                            '-map', '[out]', str(work / 'audio' / (variant + '.wav'))], check=True)
            controls.append({'id': 'musdb:' + variant, 'artist': items[-1]['artist'],
                             'labels': {**labels, 'cat:' + tag: 0}})
        print(uid, labels, flush=True)
    (minus / 'songs-minus.json').write_text(json.dumps({'tags': TAGS, 'items': controls}))
    (out / 'songs.json').write_text(json.dumps({'tags': TAGS, 'items': items}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--stems-only', action='store_true')
    args = parser.parse_args()
    if not args.stems_only:
        build(args.work)
    stem_controls(args.work)
