"""Score a new, separately sealed Astra session on one archived listening set.

This standalone comparison reads no answer from a prior listener, performs
no network requests and never updates selection.json or the app. Only the
recordings, references and two local systems need to match the original run.
Example after preparing the task, collecting new batches and sealing them:

python scripts/upload-tags/catalog_repeat.py WORK eval ANSWERS_SHA NEW_REPORT.json
"""
import argparse
import json
from pathlib import Path

from astra import LABELS
from catalog_listen import PROMPT, REFERENCES, SETS, load, seal
from catalog_score import ARCHIVE, FLAC, inventory_keys, load_decisions, read_answers, same_replay, score_rows, tag_rows
from verify_astra import require


def score(work, cohort, answer_sha):
    task = load(ARCHIVE / 'sessions.json')[cohort]
    expected = task['lockSha256']
    folder = work / 'catalog-listening' / cohort
    lock = load(folder / 'lock.json', expected)
    require(seal(work, cohort, expected)['answersSha256'] == answer_sha, 'Different batch answers')
    inventory, keys = inventory_keys(work)
    answers = read_answers(work, cohort, keys, repeat_sha=answer_sha)
    source = [] if cohort in FLAC else load(work / 'catalog-references/items.json', REFERENCES)
    original = {keys[t] for t in LABELS}
    reference = load(ARCHIVE / 'results.json')['fingerprints']
    reports = {}
    # A single blind session can mix two tests with different ground truth.
    for dataset in sorted({r['dataset'] for r in lock['clips'].values()}):
        rows, pred, identity, _ = load_decisions(work, dataset, source, inventory, keys, answers, direct_only=True)
        require(same_replay(identity, reference[dataset]), 'Changed local replay')
        info, tags = score_rows(dataset, rows, pred, original)
        reports[dataset] = dict(info, labels=tag_rows(dataset, tags, info), fingerprints=identity)
        for r in rows:
            answers.pop(r['id'])
    require(not answers and sum(s['clips'] for s in reports.values()) == task['clips'], 'Unscored answers')
    return dict(model=lock['model'], cohort=cohort, taskSha256=expected, promptSha256=PROMPT,
                answersSha256=answer_sha, cohorts=reports)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('work', type=Path)
    p.add_argument('cohort', choices=SETS)
    p.add_argument('answers_sha')
    p.add_argument('report', type=Path)
    args = p.parse_args()
    report = score(args.work, args.cohort, args.answers_sha)
    with args.report.open('x') as output:
        output.write(json.dumps(report, allow_nan=False, indent=2) + '\n')
    for dataset, results in report['cohorts'].items():
        metric = 'recall' if results['creatorTags'] else 'f1'
        print(dataset, metric, {k: v[metric] for k, v in results['scores'].items()})


if __name__ == '__main__':
    main()
