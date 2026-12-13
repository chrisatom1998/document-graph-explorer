"""Compare the complete 172-tag prompt with the displayed local decisions.

Individual clips, tags, groups and crosswalks stay in WORK. Published outputs
contain only aggregate counts and file digests. See catalog.md for the design.
"""
import argparse
import csv
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path

from astra import AGENT_SHA256, LABELS, answer_bytes, digest
from astra_selection import POLICY
from catalog_listen import FLAC, PROMPT, REFERENCES, REPEATS, SETS, canonical, load, prompt_labels
from catalog_report import tag_index
from compare import COUNTS, bootstrap, metrics
from compare_astra import input_identity
from verify_astra import BASE, MODELS, SCOPE, exact_f1, require

ARCHIVE = Path(__file__).resolve().parents[2] / 'docs/evaluations/upload-accuracy-2026-12-13/catalog'
FSD = ('tune', 'eval', 'transfer')
WEAK = ('extra-', 'freesound-', 'rare-')
SCOPES = ['before', 'release', 'incumbent', 'catalog', 'selected']


def combine(local, direct, selected):
    return (local - selected) | (direct & selected)


def pick_label(key, rows):
    """Selection only on development examples. Compare rational F1 before rounding."""
    if key.endswith(':phone ring'):
        return False
    candidate = rows['catalog']
    tp, fp = candidate['tp'], candidate['fp']
    if (candidate['positives'] < 5 or candidate['negatives'] < 5 or candidate['positiveGroups'] < 5
            or 5 * tp < 3 * (tp + fp) or 10 * tp < 3 * candidate['positives']):
        return False
    challenger = exact_f1(candidate)
    local = exact_f1(rows['release'])
    incumbent = exact_f1(rows['incumbent'])
    return challenger > local and challenger >= incumbent


def choose_policy(dev, first, second):
    """Use both expanded cohorts and the original primary label set as safeguards."""
    def passes(name):
        for cohort in (first, second):
            s = cohort['scores']
            if exact_f1(s[name]) <= max(exact_f1(s[arm]) for arm in ('release', 'incumbent')):
                return False
        original = first['original44']
        return (exact_f1(original[name]) >= exact_f1(original['incumbent'])
                and 4 * first['scores'][name]['fp'] <= 3 * first['scores']['before']['fp'])
    eligible = [k for k in ('selected', 'catalog') if passes(k)]
    return max(eligible, key=lambda k: exact_f1(dev['scores'][k])) if eligible else 'incumbent'


def count(rows, predictions):
    require(len(rows) == len(predictions) and {r['id'] for r in rows} == predictions.keys(),
            'Partial or mismatched decisions')
    groups = {}
    pos_groups = defaultdict(set)
    values = defaultdict(lambda: dict.fromkeys(COUNTS, 0))
    total = unknown = 0
    for item in rows:
        who = item['artist']
        g = groups.setdefault(who, dict.fromkeys(('tp', 'fp', 'fn', 'negatives'), 0))
        truth, predicted = item['labels'], predictions[item['id']]
        require(isinstance(predicted, set) and who, 'Expected unique tags and a recording group')
        total += len(predicted)
        unknown += len(predicted - truth.keys())
        for key, present in truth.items():
            require(type(present) is int and present in (0, 1), 'Invalid reference')
            row = values[key]
            if present:
                pos_groups[key].add(who)
                row['positives'] += 1
                outcome = 'tp' if key in predicted else 'fn'
            else:
                row['negatives'] += 1
                g['negatives'] += 1
                if key not in predicted:
                    continue
                outcome = 'fp'
            row[outcome] += 1
            g[outcome] += 1
    for key, data in values.items():
        data['positiveGroups'] = len(pos_groups[key])
    return dict(tags=dict(values), groupCounts=list(groups.values()),
                outputTags=total, unknownPredictions=unknown)


def summarize(counts, weak=False):
    score = metrics(counts['tags'].values())
    require(score['tp'] + score['fp'] + counts['unknownPredictions'] == counts['outputTags'],
            'Unaccounted predictions')
    if weak:
        require(not score['negatives'], 'Creator tags provide only positive references')
        score = {k: score[k] for k in ('tp', 'fn', 'positives', 'recall', 'measured')}
    return {**score, 'outputTags': counts['outputTags'], 'unknownPredictions': counts['unknownPredictions']}


def picker_aliases(inventory):
    aliases = {r['key']: r['pickerKey'] for r in inventory['raw']}
    aliases.update({r['reviewKey']: r['key'] for r in inventory['labels']})
    for entry in inventory['recognition']:
        if entry['pickerKey']:
            require(aliases.setdefault(entry['key'], entry['pickerKey']) == entry['pickerKey'],
                    'Conflicting picker identities')
    return aliases


def audio_fingerprint(work, dataset, records):
    """Return the cache identity and the same ordered file check without paths."""
    base = work / ('catalog-' + FLAC[dataset][0]) if dataset in FLAC else work
    extension = '.flac' if dataset in FLAC or dataset == 'transfer' else '.wav'
    content = hashlib.sha256()
    cache = input_identity(base.resolve(), records, extension, content=content)
    return cache, content.hexdigest()


def same_replay(current, archived):
    """Only compare path-independent fields after checking the audio locally."""
    fields = {'annotations', 'displaySha256', 'timbreSha256'}
    return (current.keys() == archived.keys() == fields | {'input'}
            and all(current[k] == archived[k] for k in fields))


def local(work, dataset, records, inventory):
    """Check the model identities, exact set membership and reference ordering."""
    new = dataset in FLAC
    folder = work / 'catalog-replay' / dataset if new else work / dataset
    aliases = picker_aliases(inventory)
    keys = {r['key'] for r in inventory['labels']}
    timbre = load(folder / 'timbre.json') if new else {}
    if new:
        require(timbre.keys() == {r['id'] for r in records}, 'Signal replay mismatch')
        allowed = {r['key'] for r in inventory['labels'] if r['signal']}
        require(all(isinstance(v, list) and set(v) <= allowed for v in timbre.values()), 'Unexpected timbre')
    fingerprints, decisions = {}, {}
    identity = None
    for name, policy in (('before', BASE), ('release', POLICY)):
        report = load(folder / (name + '.json'))
        rows = load(folder / (name + '-labels.json'))
        require(report['models'] == MODELS and report['policyFiles'] == policy
                and report['clapBackend'] == 'cpu' and report['scope'] == SCOPE
                and report['complete'] and not report['unscoredClips'] and report['mode'] == 'full'
                and not report['withNames'] and not report['reliableOnly'], 'Ineligible replay')
        require(report['clips'] == len(rows) == len(records) and rows.keys() == {r['id'] for r in records},
                'Wrong file set')
        current = (report['inputIdentity'], report['annotationIdentity'])
        if identity is not None:
            require(current == identity, 'Different local audio or references')
        identity = current
        fingerprints[name] = digest(canonical(rows))
        decisions[name] = {uid: ({aliases.get(t, t) for t in values} & keys) | set(timbre.get(uid, []))
                           for uid, values in rows.items()}
    cache, content = audio_fingerprint(work, dataset, records)
    require(identity[0] == cache and content == load(ARCHIVE / 'audio.json')[dataset],
            'Different audio files or stale local cache')
    return decisions, dict(input=identity[0], annotations=identity[1], displaySha256=fingerprints,
                           timbreSha256=digest(canonical(timbre)) if new else None)

INCUMBENT = {'source:drums', 'effect:siren'}


def inventory_keys(work):
    inventory = load(work / 'catalog.json')
    labels = prompt_labels((work / 'catalog-prompt.txt').read_bytes())
    keys = {r['label']: r['key'] for r in inventory['labels']}
    require(list(keys) == labels and len(set(keys.values())) == 172, 'Invalid catalog')
    require(set(LABELS) <= keys.keys() and INCUMBENT <= set(keys.values()), 'Missing original labels')
    return inventory, keys


def read_answers(work, cohort, keys, *, repeat_sha=None):
    folder = work / 'catalog-listening' / cohort
    session = load(ARCHIVE / 'sessions.json')[cohort]
    lock = load(folder / 'lock.json', session['lockSha256'])
    expected = load(ARCHIVE / 'answers.json')[cohort] if repeat_sha is None else repeat_sha
    values = load(folder / 'answers.json', expected)
    require(lock['cohort'] == cohort and lock['prompt'] == PROMPT and len(lock['parts']) == session['groups']
            and len(values) == len(lock['clips']) == session['clips']
            and values.keys() == {r['uid'] for r in lock['clips'].values()}, 'Unmatched listening set')
    require(all(isinstance(v, list) and len(set(v)) == len(v) and set(v) <= keys.keys()
                for v in values.values()), 'Invalid catalog answer')
    return {uid: {keys[t] for t in labels} for uid, labels in values.items()}


def prior(work, cohort, keys, expected):
    name = REPEATS[cohort].folder
    rows = load(work / name / 'agents-predictions.json')
    require(digest(answer_bytes(rows)) == AGENT_SHA256[name] and rows.keys() == expected,
            'Different narrow-prompt answers')
    return {uid: {keys[t] for t in v} for uid, v in rows.items()}


def source_rows(work, cohort, records, keys):
    if cohort in FLAC:
        name, split = FLAC[cohort]
        source = work / ('catalog-' + name) / (split + '.json')
        raw = load(source, load(ARCHIVE / 'manifests.json')[cohort])['items']
        mapping = {'cat:' + t: k for t, k in keys.items()}
        require(all(row['labels'].keys() <= mapping.keys() for row in raw), 'Unknown manifest label')
        return [dict(r, dataset=cohort, split=split, localOnly=False,
                     labels={mapping[t]: v for t, v in r['labels'].items()}) for r in raw]
    return [r for r in records if r['dataset'] == cohort]


def paired(data, comparisons, weak):
    output = {}
    for a, b in comparisons:
        interval = bootstrap(data[a], data[b])
        if interval is not None and weak:
            delta = interval['difference95']
            interval['difference95'] = {'recall': delta['recall']}
        output[f'{b}-{a}'] = interval
    return output


def scores(rows, decisions, weak=False):
    data = {model: count(rows, tags) for model, tags in decisions.items()}
    comparisons = [('before', 'release')]
    for model in ('catalog', 'selected', 'incumbent'):
        if model in data:
            comparisons.append(('release', model))
    if 'incumbent' in data:
        comparisons.extend([('incumbent', 'catalog'), ('incumbent', 'selected')])
    return data, {arm: summarize(row, weak) for arm, row in data.items()}, paired(data, comparisons, weak)


def narrowed(rows, decisions, labels):
    refs = [dict(row, labels={k: v for k, v in row['labels'].items() if k in labels}) for row in rows]
    require(all(len(r['labels']) == len(labels) for r in refs), 'Incomplete primary annotations')
    return scores(refs, {arm: {uid: pred & labels for uid, pred in vs.items()}
                         for arm, vs in decisions.items()})


def score_rows(dataset, rows, decisions, original):
    require(rows and len({r['split'] for r in rows}) == 1, 'Missing or mixed split')
    weak = dataset.startswith(WEAK)
    data, totals, paired95 = scores(rows, decisions, weak)
    result = dict(split=rows[0]['split'], clips=len(rows), groups=len(data['before']['groupCounts']),
                  creatorTags=weak, scores=totals, paired=paired95)
    if dataset in FSD or dataset == 'short-test':
        _, result['original44'], result['original44Paired'] = narrowed(rows, decisions, original)
    return result, {arm: d['tags'] for arm, d in data.items()}


def load_decisions(work, dataset, records, inventory, keys, listeners, selected=None, *, direct_only=False):
    source = source_rows(work, dataset, records, keys)
    require(source and all(r['labels'].keys() <= set(keys.values()) for r in source), 'Unknown label')
    decisions, hashes = local(work, dataset, source, inventory)
    # The single long development recording has no matched listening input.
    rows = [r for r in source if not r['localOnly']] if dataset == 'tune' else source
    ids = {r['id'] for r in rows}
    public = {r['id'] for r in rows if not r['localOnly']}
    require(len(ids) == len(rows) and public == (ids & listeners.keys()), 'Mismatched paired cohort')
    pred = {k: {uid: v for uid, v in d.items() if uid in ids} for k, d in decisions.items()}
    if public:
        require(public == ids, 'Mixed listening permissions')
        pred['catalog'] = {uid: listeners[uid] for uid in ids}
    if dataset in FSD and not direct_only:
        old = prior(work, dataset, keys, ids)
        pred['incumbent'] = {uid: combine(pred['release'][uid], old[uid], INCUMBENT) for uid in ids}
        if dataset == 'tune' and selected is None:
            by_arm = {k: count(rows, v)['tags'] for k, v in pred.items()}
            selected = {t for t in by_arm['catalog'] if pick_label(t, {k: m[t] for k, m in by_arm.items()})}
        require(selected is not None and selected <= {k for r in rows for k in r['labels']},
                'Missing selection or unsupported decision')
        pred['selected'] = {uid: combine(pred['release'][uid], listeners[uid], selected) for uid in ids}
    return rows, pred, hashes, selected


def select(work):
    inventory, keys = inventory_keys(work)
    records = load(work / 'catalog-references/items.json', REFERENCES)
    answers = read_answers(work, 'tune', keys)
    rows, pred, hashes, selected = load_decisions(work, 'tune', records, inventory, keys, answers)
    require(len(rows) == len(answers) == 1703 and selected <= {k['key'] for k in inventory['labels'] if k['automatic']},
            'Ineligible labels or data in development selection')
    totals, tags = score_rows('tune', rows, pred, {keys[t] for t in LABELS})
    return {'support': totals, 'local': hashes, 'tags': tags, 'selected': sorted(selected),
            'promptSha256': PROMPT, 'referenceSha256': REFERENCES, 'answersSha256': digest(
                (work / 'catalog-listening/tune/answers.json').read_bytes())}


def table(rows):
    require(rows, 'No label comparisons')
    from io import StringIO
    out = StringIO()
    writer = csv.DictWriter(out, fieldnames=list(rows[0]), lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue()


def tag_rows(dataset, tags, info):
    rows = []
    for key in sorted(tags['before']):
        row = {'dataset': dataset, 'split': info['split'], 'key': key}
        for k in ('positives', 'negatives', 'positiveGroups'):
            row[k] = tags['before'][key][k]
        for model in SCOPES:
            d = tags.get(model, {}).get(key)
            row[model + '_tp'] = d['tp'] if d else None
            row[model + '_fp'] = d['fp'] if d and not info['creatorTags'] else None
            row[model + '_fn'] = d['fn'] if d else None
        rows.append(row)
    return rows


def short_subset(rows, decisions, original, dataset='short-test'):
    """Use exact durations and keep nested diagnostics out of the session and tag totals."""
    if dataset == 'short-test':
        require(all(type(r.get('strict')) is bool and 0 < r['seconds'] <= 2.25 for r in rows),
                'Invalid short test scope')
        subset = [r for r in rows if r['strict']]
    else:
        require(dataset in ('eval', 'transfer') and all(0 < r['seconds'] <= 30 for r in rows),
                'Invalid mixed test scope')
        subset = [r for r in rows if r['seconds'] <= 2.25]
    require(0 < len(subset) < len(rows), 'Missing or invalid short subset')
    ids = {r['id'] for r in subset}
    estimates = {arm: {i: v for i, v in labels.items() if i in ids} for arm, labels in decisions.items()}
    result, tags = score_rows(dataset, subset, estimates, original)
    result['labels'] = tag_rows(dataset, tags, result)
    return result


def coverage(rows, inventory):
    by_tag = defaultdict(list)
    for r in rows:
        by_tag[r['key']].append(r)
    result = []
    for tag in inventory['labels']:
        key = tag['key']
        data = by_tag[key]
        row = {'key': key, 'group': tag['group'], 'primary44': int(tag['primary']),
               'automatic': int(tag['automatic']), 'signal': int(tag['signal']), 'hidden': int(tag['hidden'])}
        for split in ('test', 'dev'):
            support = Counter()
            both = []
            for item in data:
                if item['split'] != split:
                    continue
                source = item['dataset']
                kind = ('creator' if source.startswith(WEAK) else 'generated' if source.startswith('synthetic-')
                        else 'localOnly' if item['catalog_tp'] is None else 'recorded')
                support[kind] += item['positives']
                if kind == 'recorded' and item['positives'] and item['negatives']:
                    both.append(source)
            for kind in ('recorded', 'localOnly', 'creator', 'generated'):
                row[split + '_' + kind] = support[kind]
            row[split + '_pairedRecorded'] = ' '.join(sorted(both))
        result.append(row)
    return result


def merged_answers(work, keys, cohorts):
    answers = {}
    for cohort in cohorts:
        current = read_answers(work, cohort, keys)
        require(not answers.keys() & current.keys(), 'Repeated audio ID across listening sets')
        answers.update(current)
    return answers


def all_scores(work, short):
    inventory, keys = inventory_keys(work)
    records = load(work / 'catalog-references/items.json', REFERENCES)
    original = {keys[t] for t in LABELS}
    frozen = load(ARCHIVE / 'selection.json')
    current = select(work)
    require(same_replay(current['local'], frozen['local']) and dict(current, local=frozen['local']) == frozen,
            'Development choice changed')
    selected = set(frozen['selected'])
    listeners = merged_answers(work, keys, FSD if short else SETS)
    datasets = FSD if short else list(dict.fromkeys(r['dataset'] for r in records)) + list(FLAC)
    results, hashes, labels = {}, {}, []
    for dataset in datasets:
        rows, pred, hashes[dataset], _ = load_decisions(work, dataset, records, inventory, keys, listeners, selected)
        result, tags = score_rows(dataset, rows, pred, original)
        if dataset in FSD or dataset == 'short-test':
            require(len(tags['before']) == 61, 'Incomplete FSD references')
        if dataset == 'short-test':
            result['strict'] = short_subset(rows, pred, original)
        if dataset in ('eval', 'transfer'):
            result['oneShots'] = short_subset(rows, pred, original, dataset)
        results[dataset] = result
        labels.extend(tag_rows(dataset, tags, result))
        for r in rows:
            listeners.pop(r['id'], None)
    require(not listeners, 'Orphaned listening answers')
    verdict = choose_policy(*(results[d] for d in FSD))
    policy = (INCUMBENT if verdict == 'incumbent' else selected if verdict == 'selected' else
              {t for t, d in frozen['tags']['release'].items() if d['positives'] and d['negatives']
               and not t.endswith(':phone ring')})
    out = dict(choice=verdict, labels=sorted(policy), development=sorted(selected),
               cohorts=results, fingerprints=hashes)
    return out, labels, coverage(labels, inventory)


def write(path, value):
    text = value if isinstance(value, str) else json.dumps(value, indent=2, allow_nan=False) + '\n'
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('work', type=Path)
    cli.add_argument('step', choices=['select', 'compare', 'all'])
    cli.add_argument('output', type=Path)
    args = cli.parse_args()
    if args.step == 'select':
        selected = select(args.work)
        write(args.output / 'selection.json', selected)
        print(selected['selected'])
        return
    result, tags, support = all_scores(args.work, args.step == 'compare')
    write(args.output / 'results.json', result)
    write(args.output / 'tags.csv', table(tags))
    write(args.output / 'coverage.csv', table(support))
    if args.step == 'all':
        write(args.output / 'labels.md', tag_index(tags, inventory_keys(args.work)[0]))
    print(result['choice'], result['labels'])
    for ds, data in result['cohorts'].items():
        print(ds, {arm: round(100 * r.get('f1', r['recall']), 2) for arm, r in data['scores'].items()})


if __name__ == '__main__':
    main()
