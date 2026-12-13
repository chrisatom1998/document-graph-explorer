"""Separate one-shot cymbal comparison. Run after the 528-hit test.

python scripts/upload-tags/cymbal_panel.py WORK --fetch
python scripts/upload-tags/cymbal_panel.py WORK --prepare
python scripts/upload-tags/cymbal_panel.py WORK

Keep the recordings, attributions, per-clip predictions and listening files in
WORK outside the checkout. No share-alike audio is used for model training.
"""
import argparse
from collections import defaultdict
import csv
from pathlib import Path
import wave

from catalog_freesound import RATE, digest, prior_pcm, sha, verify, verify_audio
from catalog_listen import canonical, load
from catalog_pedals import read
from fsd import fetch
from hi_hat_panel import pcm, sources
from prepare import LICENSES, reserved_rule
from short_check import norm

SOURCE = '5b783440bd9e86a6f30581b59137635ac59ccde5eef384635bbf38fe3337d87a'
POOL = 'c87140abecde762f99c99c7a07f4b2d952b0c3948e2022459e53f37f44aad997'
WAVS = '9d6716503fecc51eaa2de2e8d63e084628cd833bebeb84d20e91dd9a5390b554'
PANELS = {
    'fit': 'd716af11535c20f860d03ca9f907203caf0f470ad34767e70f30f1a04daa7e5a',
    'valid': '03bc618f71b0efa1efc2a257527a6dffdd3c2c90c34a72fb453fb4a57f73b670',
    'test': 'fc5164fddf380bb3e60c0bc9eab8c0d5a5c75618aa0cc993f11715806d52cfdd',
}


def eligible(tags):
    return (len({'Hi-hat', 'Crash_cymbal'} & tags) == 1
            and tags.isdisjoint({'Bass_drum', 'Snare_drum', 'Drum_kit'}))


def pool(work):
    meta = work / 'meta'
    info = load(meta / 'dev_clips_info_FSD50K.json')
    test = load(meta / 'eval_clips_info_FSD50K.json')
    with (meta / 'dev.csv').open() as f:
        rows = list(csv.DictReader(f))
    reserved = reserved_rule()
    excluded = {norm(r['uploader']) for r in test.values()}
    excluded.update(norm(info[r['fname']]['uploader']) for r in rows if r['split'] != 'train')
    for dataset in ('freesound', 'extra', 'rare', 'short'):
        excluded.update(norm(r['artist'].removeprefix('freesound-user:'))
                        for r in load(work / f'catalog-{dataset}/test.json')['items'])
    selected = {}
    for row in rows:
        key = row['fname']
        record = info[key]
        artist = norm(record['uploader'])
        labels = set(row['labels'].split(','))
        if (row['split'] == 'train' and key not in test and artist and artist not in excluded
                and record['license'] in LICENSES and not reserved(key, record['uploader']) and eligible(labels)):
            selected[key] = dict(artist=artist, license=record['license'], tag='hat' if 'Hi-hat' in labels else 'crash')
    verify(digest(selected) == POOL, 'Different FSD50K training sources')
    return selected


def recordings(work, folder, download):
    files = {}
    earlier = prior_pcm(work)
    trained = {r['id'].partition(':')[2] for r in load(work / 'train/items.json')['items']}
    prior = load(work / 'transfer/prior-pcm.json')
    for key, item in sorted(pool(work).items()):
        path = work / 'audio' / (key + '.wav')
        if not path.exists():
            path = folder / 'cache' / (key + '.wav')
            if download:
                fetch('clips/dev/' + key + '.wav', path)
        raw = path.read_bytes()
        files[key] = [len(raw), sha(raw)]
        with wave.open(str(path)) as f:
            checksum = sha(f.readframes(f.getnframes()))
            verify(checksum not in earlier or (key in trained and prior.get(key) == checksum),
                   'Previous evaluation audio')
        yield 'fit', 'fsd', item['artist'], key, item['tag'] == 'hat', item['license'], raw
    verify(digest(files) == WAVS, 'Different FSD50K waveforms')
    for bank in load(Path(__file__).with_name('cymbal-sources.json'), SOURCE):
        kit, split = bank['kit'], bank['split']
        if 'repo' in bank:
            hits = defaultdict(list)
            for drum, key in bank['takes']:
                hits[drum].append(key)
            takes = {key: data for _, key, _, data in sources(
                folder, dict(bank, hits=hits), download, max_bytes=3_000_000)}
            for drum, key in bank['takes']:
                yield split, kit, bank['group'], key, drum == 'hi-hat', bank['license'], takes[key]
        else:
            for drum, key, account, size, expected in bank['takes']:
                url = f'https://cdn.freesound.org/previews/{int(key) // 1000}/{key}_{account}-hq.mp3'
                raw = read(folder / 'cache' / key, url, size, download)
                verify(len(raw) == size and sha(raw) == expected, 'Changed preview')
                artist = bank.get('group', 'freesound-account:' + account)
                yield split, kit, artist, key, drum == 'hi-hat', bank['license'], raw


def prepare(work, download=False, write=False):
    import soundfile as sf

    folder = work / 'hat-fitting'
    verify(not folder.resolve().is_relative_to(Path(__file__).resolve().parents[2]), 'Keep samples outside Git')
    if download:
        (folder / 'cache').mkdir(parents=True, exist_ok=True)
        print(sum(1 for _ in recordings(work, folder, True)), 'verified recordings')
        return
    if write:
        (folder / 'audio').mkdir(parents=True, exist_ok=True)
    # FSD50K fit audio can repeat the identical recording from the earlier
    # training set. Neither validation nor test audio may overlap that set.
    earlier = prior_pcm(work)
    prior = load(work / 'transfer/prior-pcm.json')
    seen = set()
    for path in work.glob('catalog-*/test.json'):
        if path.parent.name != 'catalog-metal':
            seen.update(r.get('pcmSha256') for r in load(path)['items'])
    rows = {split: [] for split in PANELS}
    for split, kit, creator, key, hat, licence, raw in recordings(work, folder, False):
        audio, cropped = pcm(raw)
        path = folder / 'audio' / (key + '.flac')
        if write and not path.exists():
            sf.write(path, audio, RATE, subtype='PCM_16', compression_level=.3)
        row = dict(id='cymbal:' + key, kit=kit, artist=creator, cropped=cropped, license=licence,
                   labels={'cat:hi-hat': int(hat)}, seconds=len(audio) / RATE,
                   sourceSha256=sha(raw), pcmSha256=sha(audio.tobytes()), sha256=sha(path.read_bytes()))
        verify_audio(path, row)
        repeated_fit = split == 'fit' and prior.get(key) == row['pcmSha256']
        verify(row['pcmSha256'] not in seen and (row['pcmSha256'] not in earlier or repeated_fit),
               'Duplicate excerpt')
        seen.add(row['pcmSha256'])
        rows[split].append(row)
    for split, items in rows.items():
        data = canonical(dict(items=items, tags=['hi-hat']))
        verify(sha(data) == PANELS[split], 'Different panel ' + split)
        path = folder / ('metal-' + split + '.json')
        if write and not path.exists():
            path.write_bytes(data)
        verify(path.read_bytes() == data, 'Changed panel')
        print(split, len(items), 'clips', sha(data))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    flags = parser.add_mutually_exclusive_group()
    flags.add_argument('--fetch', action='store_true')
    flags.add_argument('--prepare', action='store_true')
    args = parser.parse_args()
    prepare(args.work, args.fetch, args.prepare)
