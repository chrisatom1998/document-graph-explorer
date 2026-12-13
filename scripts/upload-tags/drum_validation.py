"""Build a validation-only control of complete, isolated drum hits.

Run `python scripts/upload-tags/drum_validation.py ../bench` with curl, NumPy
and soundfile. Keep the cached archives (~149 MiB) and WAVs outside git.
All three source repositories below declare CC0 1.0. MckAudio recorded
hardware presets, Michael Fischer sampled a Roland TR-808, and the SFZ
Instruments library supplies human handclaps. The 90 original WAVs include
24 each of kick, hi-hat and snare plus 18 claps. Labels come from the banks.
Presets, knob settings and successive claps within a bank are correlated.
Two kick pairs (TR8 001/002 and Fischer BD1025/BD5025) have normalized
zero-lag waveform correlations near 0.995 in magnitude. Treat these as
near-duplicates and use the aggregate results for validation only.
"""
import argparse
import hashlib
import io
import json
import subprocess
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import soundfile as sf

SOURCES = {
    'MckAudio/MckSamplePacks': '5db40e8fe26785c256845a5bb38921b2654a887f',
    'tidalcycles/sounds-tr808-fischer': '85fbecf1bec32553395625ea659e2a56dfd7c0e1',
    'sfzinstruments/body_percussion': '4ac9d8966679c648b62fa10a188179e186b97f24',
}
SELECTION_SHA256 = 'a08371aa816728e67e660219d8fd7bdb59ae7390afbbdd916c665d27cbdeea68'
TAGS = ['clap', 'hi-hat', 'kick', 'snare']

# Audited preset numbers from the source WAV names. HATS includes other
# cymbals and SD includes rolls and rim shots. Use only named single hits.
PRESETS = {
    'DR5/BD': (1, 3, 5, 7, 9, 11, 16, 19, 23, 31),
    'DR5/HATS': (1, 2, 4, 5, 6, 7, 9, 10),
    'DR5/PERC': (35,),
    'DR5/SD': (1, 7, 11, 16, 19, 22, 25, 32),
    'RX5/BD': (3,),
    'RX5/HATS': (1,),
    'RX5/PERC': (1,),
    'RX5/SD': (6, 7, 11),
    'TR8/BD': (1, 2, 4, 6, 9, 11, 15, 17),
    'TR8/HATS': (1, 2, 4, 7, 8, 11, 12, 13, 14),
    'TR8/PERC': (17, 18, 19, 20, 21),
    'TR8/SD': (1, 3, 5, 7, 8, 10, 13, 14),
}


def identify(folder, name):
    if folder in PRESETS and int(name[:3]) in PRESETS[folder]:
        bank, section = folder.split('/')
        tag = {'BD': 'kick', 'HATS': 'hi-hat', 'PERC': 'clap', 'SD': 'snare'}[section]
        return bank, tag
    # Fischer's two-knob samples use a four-digit suffix for the settings.
    if folder in ('bd8', 'sd8') and name[2:6] in ('0000', '1025', '2550', '5025', '7575'):
        return 'TR-808', 'kick' if folder == 'bd8' else 'snare'
    if folder in ('ch8', 'oh8', 'cp8'):
        return 'TR-808', 'clap' if folder == 'cp8' else 'hi-hat'
    if folder == 'Samples/body' and name.startswith('handclap_'):
        return 'body', 'clap'


def hits(cache):
    for repo, revision in SOURCES.items():
        archive = cache / f'{revision}.zip'
        if not archive.exists():
            url = f'https://codeload.github.com/{repo}/zip/{revision}'
            part = archive.with_suffix('.part')
            subprocess.run(['curl', '-fsSL', '--retry', '3', '-o', str(part), url], check=True)
            part.replace(archive)
        with ZipFile(archive) as files:
            for path in sorted(files.namelist()):
                if not path.lower().endswith('.wav'):
                    continue
                folder, _, name = path.split('/', 1)[1].rpartition('/')
                if match := identify(folder, name):
                    bank, tag = match
                    yield repo + '/' + bank, tag, files.read(path)


def build(work):
    audio = work / 'audio'
    out = work / 'valid-drums'
    cache = out / 'sources'
    cache.mkdir(parents=True, exist_ok=True)
    audio.mkdir(exist_ok=True)
    items, clips, seen = [], {}, set()
    for bank, hit, data in hits(cache):
        samples, rate = sf.read(io.BytesIO(data), dtype='float32', always_2d=True)
        mono = samples.mean(axis=1)
        if not 0 < len(mono) < 2.25 * rate or not np.isfinite(mono).all() or np.mean(mono**2) <= 1e-8:
            raise ValueError(f'Invalid {bank} {hit}')
        key = hashlib.sha256(mono.tobytes()).digest()
        if key in seen:
            raise ValueError(f'Duplicate {bank} {hit}')
        seen.add(key)
        uid = 'valid-drums-' + hashlib.sha256(data).hexdigest()
        clips[uid] = data
        # Same weak-label convention as drums.py. Ignore clap vs snare.
        labels = {'cat:' + tag: int(tag == hit) for tag in TAGS if {tag, hit} != {'clap', 'snare'}}
        items.append({'id': 'drums:' + uid, 'artist': bank, 'labels': labels})
    # Verify original audio bytes and annotations, independent of ZIP compression.
    manifest = json.dumps({'items': items, 'tags': TAGS}) + '\n'
    if hashlib.sha256(manifest.encode()).hexdigest() != SELECTION_SHA256:
        raise ValueError('Unexpected validation drum selection')
    for uid, data in clips.items():
        (audio / (uid + '.wav')).write_bytes(data)
    (out / 'valid-drums.json').write_text(manifest)
    print('valid-drums', len(items), 'clips')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    build(parser.parse_args().work)
