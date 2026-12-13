"""Build bass-hit for local, noncommercial evaluation only.

Jakob Abeßer, Fraunhofer IDMT, IDMT-SMT-Bass 1.1, CC BY-NC-ND 4.0
https://doi.org/10.5281/zenodo.7188892
https://www.idmt.fraunhofer.de/en/publications/datasets/bass.html
No training or redistribution. Keep the original, unmodified WAVs outside git.
Earlier policies used this corpus for evaluation. This is a regression guard.

Install stream-unzip==0.0.101 and curl, then run
`python scripts/upload-tags/bass.py ../bench`. Streams the 1.58 GB ZIP.
Whole notes only, duration at most 2.25 s. Take up to 22 from each
technique, cycling through instruments. This gives 262 unique notes on
four bass IDs across 15 styles. Only two picked and three fingerstyle
normal notes qualify. Repeated notes on each instrument are correlated.
"""
import argparse
import hashlib
import io
import json
import subprocess
import wave
from collections import defaultdict
from pathlib import Path

from stream_unzip import stream_unzip

SOURCE = 'https://zenodo.org/records/7188892/files/IDMT-SMT-BASS.zip'
TAGS = ['bass guitar', 'synthesizer', 'synth bass', 'piano', 'electric piano', 'double bass', 'guitar']
PER_STYLE = 22
SELECTION_SHA256 = '14c94b987f99f06533419feccff4e641e4623dcb98f4263a7c31273a097fedcf'


def archive():
    digest = hashlib.md5(usedforsecurity=False)  # Published Zenodo checksum.
    with subprocess.Popen(['curl', '-fsSL', SOURCE], stdout=subprocess.PIPE) as request:
        def chunks():
            while chunk := request.stdout.read(1 << 20):
                digest.update(chunk)
                yield chunk
        stream = chunks()
        for name, _, parts in stream_unzip(stream):
            data = b''.join(parts)
            if name.lower().endswith(b'.wav'):
                yield name.decode(), data
        for _ in stream:
            pass
        if request.wait() or digest.hexdigest() != '884d77260aaaa3df7557f77a6b3aef18':
            raise ValueError('Incomplete or changed IDMT archive')


def choose():
    groups = defaultdict(lambda: defaultdict(list))
    seen = set()
    for index, (path, data) in enumerate(archive(), 1):
        if index % 500 == 0:
            print(index, 'of 5306 WAVs', flush=True)
        # ES/NO repeats all 469 PS/FS files.
        if path.startswith('ES/NO/'):
            continue
        with wave.open(io.BytesIO(data)) as note:
            if note.getnframes() > 2.25 * note.getframerate():
                continue
            pcm = note.readframes(note.getnframes())
        key = hashlib.sha256(pcm).digest()
        if key in seen:
            continue
        seen.add(key)
        technique, name = path.rsplit('/', 1)
        guitar = name.split('_')[1]
        rank = hashlib.sha256(('dge-idmt-v1:' + path).encode()).hexdigest()
        pool = groups[technique][guitar]
        pool.append((rank, data))
        pool.sort()
        del pool[PER_STYLE:]
    for style, by_guitar in sorted(groups.items()):
        ranked = sorted((i, rank, guitar, data) for guitar, pool in by_guitar.items()
                        for i, (rank, data) in enumerate(pool))
        print(style, min(PER_STYLE, len(ranked)))
        for _, rank, guitar, data in ranked[:PER_STYLE]:
            yield rank, guitar, data


def build(work):
    audio = work / 'audio'
    audio.mkdir(exist_ok=True, parents=True)
    items = []
    for rank, guitar, data in choose():
        uid = 'bass-hit-' + rank[:20]
        (audio / (uid + '.wav')).write_bytes(data)
        items.append({'id': 'idmt:' + uid, 'artist': 'idmt:bass-' + guitar,
                      'labels': {'cat:' + tag: int(tag == 'bass guitar') for tag in TAGS}})
    selection = '\n'.join(sorted(i['id'] for i in items))
    if hashlib.sha256(selection.encode()).hexdigest() != SELECTION_SHA256:
        raise ValueError('Unexpected IDMT note selection')
    out = work / 'bass-hit'
    out.mkdir(exist_ok=True)
    result = {'source': SOURCE, 'tags': TAGS, 'items': sorted(items, key=lambda i: i['id'])}
    (out / 'bass-hit.json').write_text(json.dumps(result))
    print(len(items), 'notes on', len({item['artist'] for item in items}), 'basses')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    build(parser.parse_args().work)
