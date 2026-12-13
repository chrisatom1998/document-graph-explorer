"""Use only development audio to assign sound labels to the two models.

The local release and the 44-label audio prompt are held fixed. Export
aggregate counts so a reviewer can reproduce the assignment without clips.
"""
import argparse
import json
from pathlib import Path

from astra import AGENT_SHA256, DEVELOPMENT, LABELS, MODEL, check_lock, collect, digest, require_public, unique_fields
from compare import compare_counts
from compare_astra import (annotation_identity, count, input_identity, local_labels,
                           read_decisions, verify_local)
from report import load
from verify_astra import MODELS, SCOPE, exact_f1, require

POLICY = {
    'learned': '18e73441f69b20d2b1bc8fae80c42e6adb6ca7fd1a2ce8e4f9ccfe950f8b30ed',
    'shortClip': 'a0c7246688cbe8e128472a819b3ab6df6e63aa1c3ddf28a6ca2cc5e5b05ebba9',
    'policy': 'b8ab05a24968180d53370763d86ca8728736e144edd47ce679f43f46a862719d',
}


def use_astra(local, astra):
    """At least 5 positives, 60% precision, 30% recall and strictly higher F1."""
    tp, fp, fn = (astra[k] for k in ('tp', 'fp', 'fn'))
    return (tp + fn >= 5 and 5 * tp >= 3 * (tp + fp) and 10 * tp >= 3 * (tp + fn)
            and exact_f1(astra) > exact_f1(local))


def choose(rows):
    selected = []
    require(set(rows) == set(LABELS), 'Missing or unexpected label in development evidence')
    for label in LABELS:
        pair = rows[label]
        for values in pair.values():
            require(set(values) == {'tp', 'fp', 'fn'} and all(type(x) is int and x >= 0 for x in values.values())
                    and sum(values.values()) <= 1703, 'Impossible development counts')
        require(pair['local']['tp'] + pair['local']['fn'] == pair['astra']['tp'] + pair['astra']['fn'],
                'Unequal reference support')
        if use_astra(pair['local'], pair['astra']):
            selected.append(label)
    return selected


def provenance():
    return dict(dataset='tune', clips=1703, model=MODEL, promptSha256=digest(DEVELOPMENT.prompt.encode()),
                lockSha256=DEVELOPMENT.sha256, answersSha256=AGENT_SHA256[DEVELOPMENT.folder],
                localModels=MODELS, localPolicy=POLICY, scope=SCOPE)


def load_selection(path):
    evidence = json.loads(path.read_text(), object_pairs_hook=unique_fields)
    require(evidence['provenance'] == provenance(), 'Different development run')
    selected = choose(evidence['byLabel'])
    require(evidence['selected'] == selected, 'Selected labels disagree with development counts')
    return selected


def select(work):
    lock = check_lock(work, DEVELOPMENT)
    require_public(lock, DEVELOPMENT)
    answers = collect(work, lock, 'agents', DEVELOPMENT)
    base = load(work, 'tune', 'release', 'full')
    items = json.loads((work / 'tune/tune.json').read_text())['items']
    seconds = json.loads((work / 'tune/durations.json').read_text())
    keys = {k: k.split(':', 1)[1] for k in base['current']}
    require(set(keys.values()) == set(LABELS) and len(keys) == len(LABELS)
            and base['policyFiles'] == POLICY and base['models'] == MODELS
            and base['scope'] == SCOPE and base['clapBackend'] == 'cpu'
            and base['inputIdentity'] == input_identity(work, items)
            and base['annotationIdentity'] == annotation_identity(items, keys),
            'Wrong local model, annotations or input audio')
    rows = read_decisions((work / 'tune/release-labels.json').read_bytes())
    local = local_labels(rows, keys)
    verify_local(count(items, seconds, local, keys), base)
    included = [r for r in items if 0 < seconds[r['id']] <= 30]
    require(len(included) == len(answers) == 1703 and all(r['id'].startswith('fsd50k-dev:') for r in included)
            and all(s['seconds'] == seconds[s['uid']] for s in lock['clips'].values()), 'Wrong development scope')
    subset = {r['id']: local[r['id']] for r in included}
    reports = {'local': count(included, seconds, subset, keys), 'astra': count(included, seconds, answers, keys)}
    by_label = {
        label: {name: {k: data['current'][key]['all'][k] for k in ('tp', 'fp', 'fn')}
                for name, data in reports.items()} for key, label in keys.items()
    }
    return dict(provenance=provenance(), selected=choose(by_label), byLabel=by_label,
                development=compare_counts(reports['local'], reports['astra'])[0]['all'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    result = select(args.work)
    args.output.write_text(json.dumps(result, indent=2, allow_nan=False) + '\n')
    print('Astra assigned', len(result['selected']), 'labels', load_selection(args.output))
