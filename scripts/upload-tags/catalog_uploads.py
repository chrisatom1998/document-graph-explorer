"""Select a reference-only browser check of all 172 sound tags.

    python scripts/upload-tags/catalog_uploads.py WORK
    python scripts/upload-tags/catalog_uploads.py WORK --prepare

The default is a read-only size estimate. After the catalog listening inputs
have been prepared, --prepare verifies the original unpadded audio and freezes
each panel with scripts/benchmarks/prepare.mjs. Only plan.json is shareable.

All eight matched instrument, vocal and media sets are included. For other
sources, first choose a reference for each label using the same support-only
rule as the per-tag report. Cover up to five positives and negatives in the
chosen source, with up to five positive groups, or three listed examples for
creator-only tags. A recording can help several labels, and all its known
pairs stay in the manifest even when this exceeds a quota. This deliberately
enriched sample is a diagnostic on existing test sets, never a new holdout.
"""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import subprocess
import tempfile
import wave

from astra import digest, transfer_pcm
from catalog_listen import FLAC, PROMPT, REFERENCES, anonymous, load
from catalog_report import rank_reference
from catalog_score import ARCHIVE, WEAK, inventory_keys, source_rows
from focused_browser import PREPARE, group
from verify_astra import require

MATCHED = ('orchestra-test', 'percussion-test', 'strings-test', 'winds-test',
           'melodies-test', 'keys-test', 'voices-test', 'media-test')
# Keep the original 26 panels in order. Each new contrast appends one or more panels.
SUPPLEMENTS = ('ensemble-test', 'hits-test', 'pedals-test', 'solos-test', 'producer-test')
FIRST = 'ccf7eae515151d8d87e4acaa31386a075560d06ff7c81d110c8ff0f1b5b66a26'
SECOND = '0fb9c7a30f57dd1d46e10caf419d9dce3f4248f140866bd6a24b97b5be212c1a'
SEED = 'dge-uploads-v1'


def rank(row, stage):
    return digest(f"{SEED}|{stage}|{row['id']}".encode())


def references(work, keys, supplements=()):
    """Use only pinned test annotations and listening inputs. Never load answers."""
    source = load(work / 'catalog-references/items.json', REFERENCES)
    sessions = load(ARCHIVE / 'sessions.json')
    locks = {}
    datasets = set()
    # Later supplemental recordings must not reselect the frozen 649 clips.
    panels = [*MATCHED, 'freesound-test', 'extra-test', 'rare-test', 'short-test']
    for name in ['eval', 'transfer', 'music', 'hits', 'notes', *panels, *supplements]:
        lock = load(work / 'catalog-listening' / name / 'lock.json', sessions[name]['lockSha256'])
        require(lock['cohort'] == name and lock['prompt'] == PROMPT, 'Changed listening inputs')
        for clip in lock['clips'].values():
            require(clip['uid'] not in locks, 'Duplicate recording ID')
            locks[clip['uid']] = clip
            datasets.add(clip['dataset'])
    groups = {}
    for dataset in [*sorted(datasets.difference(supplements)), *supplements]:
        rows = source_rows(work, dataset, source, keys)
        for r in rows:
            require(r['split'] == 'test' and not r['localOnly'], 'Forbidden audio')
            lock = locks.pop(r['id'])
            require(lock['dataset'] == dataset and 0 < lock['seconds'] <= 30
                    and abs(r.get('seconds', lock['seconds']) - lock['seconds']) < .001
                    and r['artist'] and all(type(v) is int and v in (0, 1) for v in r['labels'].values()),
                    'Mismatched recording or sparse truth')
            r.update(seconds=lock['seconds'], lock=lock)
        groups[dataset] = rows
    require(not locks, 'Unmatched listening recordings')
    return groups


def prefer(groups):
    """Rank before removing duplicates to use exactly the original truth totals."""
    options = defaultdict(list)
    for dataset, rows in groups.items():
        counts = Counter((k, v) for row in rows for k, v in row['labels'].items())
        for (key, sign), n in counts.items():
            if sign == 1:
                options[key].append(dict(dataset=dataset, positives=n, negatives=counts[key, 0]))
    return {k: min(v, key=rank_reference)['dataset'] for k, v in options.items()}


def cover(rows, targets, weak):
    """Greedy quota coverage. Prefer new positive groups, then a fixed hash."""
    if not targets:
        return []
    pool = {}
    for r in sorted(rows, key=lambda r: rank(r, 'cover')):
        pool.setdefault(r['lock']['sha256'], r)
    offers = {sha: [(key, value) for key, value in r['labels'].items() if key in targets]
              for sha, r in pool.items()}
    support = Counter(pair for pairs in offers.values() for pair in pairs)
    need = {pair: min(3 if weak else 5, n) for pair, n in support.items()}
    groups, seen = defaultdict(set), defaultdict(set)
    for sha, pairs in offers.items():
        for key, sign in pairs:
            if sign:
                groups[key].add(pool[sha]['artist'])
    for key in targets:
        require(support[key, 1] and bool(support[key, 0]) != weak, 'Missing explicit reference')
    distinct = {k: min(need[k, 1], len(groups[k])) for k in targets}
    selected = []
    while distinct or need:
        best, gain = None, (0, 0)
        for sha, r in pool.items():
            novel = sum(v and k in distinct and r['artist'] not in seen[k] for k, v in offers[sha])
            priority = (novel, sum(p in need for p in offers[sha]))
            if priority > gain:
                best, gain = sha, priority
        require(best is not None, 'Unreachable coverage target')
        r = pool.pop(best)
        selected.append(r)
        for key, value in offers[best]:
            pair = key, value
            if pair in need:
                need[pair] -= 1
                if not need[pair]:
                    del need[pair]
            if value and key in distinct:
                seen[key].add(r['artist'])
                if len(seen[key]) == distinct[key]:
                    del distinct[key]
    return selected


def chunks(rows):
    group, seconds = [], 0
    for row in sorted(rows, key=lambda r: rank(r, 'order')):
        require(0 < row['seconds'] <= 30, 'Invalid duration')
        if len(group) == 45 or seconds + row['seconds'] > 700:
            yield group
            group, seconds = [], 0
        group.append(row)
        seconds += row['seconds']
    if group:
        yield group


def path_for(work, row):
    dataset = row['dataset']
    base = work / ('catalog-' + FLAC[dataset][0]) if dataset in FLAC else work
    extension = '.flac' if dataset in FLAC or dataset == 'transfer' else '.wav'
    return base / 'audio' / (row['id'].split(':')[1] + extension)


def select(work, *, original=False):
    _, keys = inventory_keys(work)
    supplements = () if original else SUPPLEMENTS
    groups = references(work, keys, supplements)
    initial = prefer({k: rows for k, rows in groups.items() if k not in supplements})
    require(set(initial) == set(keys.values()) and sum(not n.startswith(WEAK) for n in initial.values()) == 100,
            'Changed original catalog coverage')
    primary = prefer(groups)
    require(initial.keys() == primary.keys(), 'Different sound picker')
    panels, seen, signs = [], set(), defaultdict(set)
    for dataset, rows in groups.items():
        targets = {k for k, name in initial.items() if name == dataset}
        chosen = rows if dataset in MATCHED + supplements else cover(rows, targets, dataset.startswith(WEAK))
        for r in chosen:
            sha = r['lock']['sha256']
            require(sha not in seen and r['labels'], 'Repeated waveform or no reference')
            seen.add(sha)
            for key, sign in r['labels'].items():
                if primary[key] == dataset:
                    signs[key].add(sign)
        for batch in chunks(chosen):
            panels.append(dict(name=f'p{len(panels) + 1:02d}', dataset=dataset, clips=len(batch),
                               seconds=sum(r['seconds'] for r in batch), rows=batch))
    require(sum(p['clips'] for p in panels if p['dataset'] in MATCHED) == 306, 'Missing matched controls')
    require(all(signs[k] == ({1} if n.startswith(WEAK) else {0, 1}) for k, n in primary.items()),
            'Uncovered reference')
    return dict(version=1, labels=sorted(primary), primary=primary, clips=len(seen),
                seconds=sum(p['seconds'] for p in panels),
                bytes=sum(path_for(work, r).stat().st_size for p in panels for r in p['rows']), panels=panels)


def check_prefix(plan, first):
    """Allow only new panels at the end. Keep every file and truth value in prior panels."""
    size = len(first['panels'])
    require(plan['labels'] == first['labels'] and plan['panels'][:size] == first['panels']
            and plan['clips'] == first['clips'] + sum(p['clips'] for p in plan['panels'][size:])
            and all(p['dataset'] in SUPPLEMENTS for p in plan['panels'][size:]), 'Changed original upload sample')


def checked_audio(path, row):
    lock = row['lock']
    sha = digest(path.read_bytes())
    require(sha == lock.get('source', sha) == row.get('sha256', sha), 'Changed audio file')
    if path.suffix == '.flac':
        pcm = transfer_pcm(path)
    else:
        with wave.open(str(path)) as source:
            require(source.getparams()[:3] == (1, 2, lock['rate']), 'Unexpected original WAV encoding')
            pcm = source.readframes(source.getnframes())
    require(digest(anonymous(pcm, lock['rate'])) == lock['sha256'], 'Different original audio')
    return sha


def prepare_panel(work, stage, panel, labels, inventory):
    clips, hashes = [], []
    for r in panel.pop('rows'):
        path = path_for(work, r)
        hashes.append(checked_audio(path, r))
        clips.append(dict(id=rank(r, 'id'), group=group(r), path=str(path), split='test',
                          kind='one-shot' if r['seconds'] <= 2.25 else 'sample',
                          truth={k: r['labels'].get(k) for k in labels},
                          provenance=dict(type='published-annotation', reference=r['dataset'] + ' ' + r['id'])))
    inventory.write_text(json.dumps(dict(labels=labels, clips=clips)))
    directory = stage / panel['name']
    subprocess.run(['node', PREPARE, inventory, directory], check=True)
    frozen = load(directory / 'manifest.json')['clips']
    require(hashes == [clip['sha256'] for clip in frozen]
            and all(digest((directory / 'audio' / clip['file']).read_bytes()) == clip['sha256'] for clip in frozen),
            'Changed browser inputs')
    panel['manifestSha256'] = (directory / 'manifest.sha256').read_text().strip()


def prepare(work, plan):
    target = work / 'catalog-uploads'
    require(not target.exists(), 'Use a fresh output directory')
    with tempfile.TemporaryDirectory(dir=work) as tmp:
        stage = Path(tmp) / 'panels'
        stage.mkdir()
        inventory = Path(tmp) / 'inventory.json'
        for panel in plan['panels']:
            prepare_panel(work, stage, panel, plan['labels'], inventory)
        if any(p['dataset'] in SUPPLEMENTS for p in plan['panels']):
            check_prefix(plan, load(ARCHIVE / 'upload-plan.json', FIRST))
        if any(p['dataset'] == 'producer-test' for p in plan['panels']):
            check_prefix(plan, load(ARCHIVE / 'upload-733.json', SECOND))
        (stage / 'plan.json').write_text(json.dumps(plan, indent=2, sort_keys=True, allow_nan=False) + '\n')
        stage.rename(target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--prepare', action='store_true')
    parser.add_argument('--original', action='store_true', help='Reproduce only the original 649 uploads')
    args = parser.parse_args()
    work = args.work.resolve()
    require(not (work / 'catalog-uploads').resolve().is_relative_to(Path(__file__).resolve().parents[2]),
            'Keep audio and manifests outside Git')
    selection = select(work, original=args.original)
    print({k: selection[k] for k in ('clips', 'bytes', 'seconds')}, 'panels', len(selection['panels']), flush=True)
    if args.prepare:
        prepare(work, selection)
