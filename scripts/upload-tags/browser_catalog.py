"""Check the full browser decisions against the expanded, sparse FSD50K references.

No model calls. Run after browser-report.mjs, primary-browser.mjs and the two
private catalog-browser.mjs exports. Only the aggregate result is shareable.
"""
import argparse
import json
from pathlib import Path

from astra import LABELS, anonymous_wav, digest
from astra_selection import POLICY
from catalog_listen import PROMPT, REFERENCES, load
from catalog_score import (ARCHIVE, INCUMBENT, combine, inventory_keys, picker_aliases, prior,
                           read_answers, score_rows, tag_rows)
from focused_browser import FOCUSED_MANIFEST, MIXED_MANIFEST, group, read_manifest
from verify_astra import BASE, check_metrics, require

PANELS = {'mixed': MIXED_MANIFEST, 'focused': FOCUSED_MANIFEST}


def native(bundle, paired, manifest, policy, aliases, keys):
    origin = bundle['origin']
    require(origin['manifestSha256'] == paired['manifest'] == manifest
            and paired['build'] == origin['buildSha256']
            and origin['taggerPolicySha256'] == paired['taggerPolicySha256'] == policy['policy']
            and paired['classifiers'] == origin['classifiers']
            and all(paired['classifiers'][k] == policy[k] for k in ('learned', 'shortClip'))
            and paired['graphSha256'] == origin['graphSha256'], 'Different browser evidence')
    labels = bundle['labels']
    require(len(labels) == paired['clips'] and all(isinstance(v['tags'], list)
            and all(isinstance(t, str) for t in v['tags']) for v in labels.values()), 'Invalid browser decisions')
    return {uid: {aliases.get(t, t) for t in row['tags']} & keys for uid, row in labels.items()}


def match_inputs(folder, manifest, references, waves, bundles):
    rows = []
    for clip in manifest['clips']:
        uid = clip['provenance']['reference'].split()[-1]
        r = references[uid]
        path = folder / 'audio' / clip['file']
        raw = digest(path.read_bytes())
        require(raw == clip['sha256'] and all(d['labels'][uid]['sha256'] == raw for d in bundles)
                and digest(anonymous_wav(path)[0]) == waves[uid], 'Different audio')
        require(group(r) == clip['group'] and all(v == r['labels'][k] for k, v in clip['truth'].items()),
                'Different uploader or annotations')
        rows.append(r)
    return rows


def score(work, folder, before, after, primary):
    pair = load(after / 'pair.json')
    direct = load(primary)
    digest_id = PANELS[direct['cohort']]
    manifest = read_manifest(folder, digest_id)
    require(direct['manifestSha256'] == digest_id and direct['graphSha256'] == pair['after']['graphSha256']
            and direct['comparisons']['primary']['coverage']['localOnly'] == 0, 'Unmatched direct response')
    inventory, keys = inventory_keys(work)
    aliases = picker_aliases(inventory)
    references = {r['id']: r for r in load(work / 'catalog-references/items.json', REFERENCES)
                  if r['dataset'] == 'eval'}
    wide = read_answers(work, 'eval', keys)
    narrow = prior(work, 'eval', keys, references.keys())
    selection = load(ARCHIVE / 'selection.json')
    require(selection['promptSha256'] == PROMPT, 'Different development prompt')
    selected = set(selection['selected'])
    bundles = [load(d / 'catalog-native.json') for d in (before, after)]
    lock = load(work / 'catalog-listening/eval/lock.json', load(ARCHIVE / 'sessions.json')['eval']['lockSha256'])
    rows = match_inputs(folder, manifest, references, {r['uid']: r['sha256'] for r in lock['clips'].values()}, bundles)
    old, local = [native(b, pair[n], digest_id, p, aliases, set(keys.values()))
                  for b, n, p in zip(bundles, ('before', 'after'), (BASE, POLICY))]
    estimates = dict(before=old, release=local, catalog={i: wide[i] for i in local},
                     incumbent={i: combine(v, narrow[i], INCUMBENT) for i, v in local.items()},
                     selected={i: combine(v, wide[i], selected) for i, v in local.items()})
    info, tags = score_rows('eval', rows, estimates, {keys[label] for label in LABELS})
    expected = {'before': pair['before']['all']['overall'], 'release': pair['after']['all']['overall'],
                'incumbent': direct['comparisons']['primary']['all']}
    for name, counts in expected.items():
        check_metrics(info['original44'][name], {k: counts[k] for k in ('tp', 'fp', 'fn', 'f1', 'macroF1')})
    return dict(cohort=direct['cohort'], manifestSha256=digest_id, promptSha256=PROMPT,
                graphs=[b['origin']['graphSha256'] for b in bundles],
                labels=tag_rows('eval', tags, info), **info)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('work', 'folder', 'before', 'after', 'primary', 'output'):
        parser.add_argument(arg, type=Path)
    cli = parser.parse_args()
    result = score(cli.work, cli.folder, cli.before, cli.after, cli.primary)
    cli.output.write_text(json.dumps(result, indent=2, allow_nan=False) + '\n')
    print(result['cohort'], {k: round(100 * v['f1'], 2) for k, v in result['scores'].items()})
