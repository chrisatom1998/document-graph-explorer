"""Verify the updated short-clip policy against all frozen replay decisions.

Run after replaying the same inputs under the veto prefix. No waveforms,
recording IDs, per-file labels or paths are exported.
"""
import argparse
import json
from pathlib import Path

from astra import digest
from astra_selection import POLICY
from catalog_listen import FLAC, canonical, load
from catalog_score import ARCHIVE
from compare_astra import read_decisions
from cymbal_trial import KEY, VETO, matched
from verify_astra import require

FILE = 'short-clips/replay.json'
CONTEXT = {'eval': ('fast', 'with-names', 'reliable-only'),
           'transfer': ('fast', 'reliable-only'), 'tune': ('fast', 'with-names', 'reliable-only')}


def local_policy(checkout):
    policy = checkout / 'src/audio/taggerPolicy.json'
    require(digest(policy.read_bytes()) == VETO['policy'], 'Unknown local policy')
    data = load(policy)
    tags = [tag for tag in data['tags'] if 'oneShotCrashVeto' in tag]
    require(len(tags) == 1 and tags[0]['output'] == 'cat:hi-hat'
            and tags[0].pop('oneShotCrashVeto') == dict(crash=.5, cymbal=.09), 'Changed one-shot check')
    require(digest((json.dumps(data, ensure_ascii=False, indent=1) + '\n').encode()) == POLICY['policy'],
            'Other policy changes')
    return VETO


def compare_mode(folder, mode, dev):
    suffix = '' if mode == 'full' else '-' + mode
    first, second = [load(folder / (tag + suffix + '.json')) for tag in ('release', 'veto')]
    for source, policy in [(first, POLICY), (second, VETO)]:
        require(source['complete'] and source['policyFiles'] == policy and not source['unscoredClips']
                and source['mode'] == ('fast' if mode == 'fast' else 'full')
                and source['withNames'] == (mode == 'with-names')
                and source['reliableOnly'] == (mode == 'reliable-only'), 'Incomplete or wrong replay')
    require(all(first[k] == second[k] for k in
                ('models', 'inputIdentity', 'annotationIdentity', 'scope', 'clips', 'clapBackend', 'clapAudio')),
            'Different replay inputs')
    a, b = first['current'], second['current']
    require(a.keys() == b.keys(), 'Different scopes')
    if not dev:
        require(a == b and first['groupCounts'] == second['groupCounts'], 'Test scores changed')
        return 0
    require({k for k in a if a[k] != b[k]} == {KEY}, 'Other development differences')
    old, new = a[KEY]['all'], b[KEY]['all']
    require(old['tp'] == new['tp'] and old['fn'] == new['fn'] and old['fp'] == new['fp'] + 1,
            'Unexpected development change')
    return 1


def compare_set(folder, name, reference, count):
    evidence = load(folder / 'veto.json')
    matched(evidence, VETO)
    dev = name == 'tune'
    require(evidence['clips'] == count + int(dev) and evidence['annotationIdentity'] == reference['annotations'],
            'Unexpected recordings or labels')
    old, new = [read_decisions((folder / (prefix + '-labels.json')).read_bytes()) for prefix in ('release', 'veto')]
    require(old.keys() == new.keys() and len(old) == evidence['clips']
            and digest(canonical(old)) == reference['displaySha256']['release'], 'Changed prior answers')
    changed = 0
    for uid, before in old.items():
        after = new[uid]
        if before != after:
            require(dev and KEY in before and [k for k in before if k != KEY] == after,
                    'Policy changed unexpected tags')
            changed += 1
    modes = {m: compare_mode(folder, m, dev) for m in ('full', *CONTEXT.get(name, ()))}
    require(changed == modes['full'], 'Mismatch with app decisions')
    return dict(recordings=len(new), decisions=digest(canonical(new)), removedExtras=modes)


def report(work):
    original = load(ARCHIVE / 'results.json')
    parts = {}
    for name, row in original['cohorts'].items():
        folder = (work / 'catalog-replay' if name in FLAC else work) / name
        parts[name] = compare_set(folder, name, original['fingerprints'][name], row['clips'])
    return dict(before=POLICY, after=VETO, cohorts=parts)


def verify(folder, checkout):
    evidence = load(folder / FILE)
    original = load(folder / 'catalog/results.json')
    require(evidence['before'] == POLICY and evidence['after'] == local_policy(checkout),
            'Release files differ from checkout')
    require(original['cohorts'].keys() == evidence['cohorts'].keys(), 'Missing dataset')
    for name, item in evidence['cohorts'].items():
        dev = name == 'tune'
        require(item['recordings'] == original['cohorts'][name]['clips'] + int(dev)
                and item['removedExtras'] == dict.fromkeys(('full', *CONTEXT.get(name, ())), int(dev)),
                'Missing or different comparison')
        same = item['decisions'] == original['fingerprints'][name]['displaySha256']['release']
        require(same != dev, 'Inconsistent recording-level hashes')
    return evidence


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work', type=Path, help='Recheck private decisions and print aggregate results')
    args = parser.parse_args()
    if args.work:
        print(json.dumps(report(args.work.resolve()), indent=2))
    else:
        verify(ARCHIVE.parent, Path(__file__).resolve().parents[2])
        print('Verified local replay hashes and the short-clip policy change.')
