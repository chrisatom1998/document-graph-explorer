"""Offline checks of the complete picker experiment and its decision."""
import csv
import unittest
from pathlib import Path

from catalog_listen import load
from catalog_report import compare_labels, rank_reference
from verify_catalog import check_sessions, parse_counts, verify

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / 'docs/evaluations/upload-accuracy-2026-12-13/catalog'


class TestVerifyCatalog(unittest.TestCase):
    def test_compare_exact_values_and_keep_creator_recovery_separate(self):
        # Both F1 scores round to 100.0% in the table, but one contains an extra false alarm.
        matched = dict(positives=5000, negatives=10, positiveGroups=5,
                       before_tp=5000, before_fp=1, release_tp=5000, release_fp=0,
                       catalog_tp=5000, catalog_fp=0)
        creator = dict(positives=7, negatives=0, positiveGroups=1, before_tp=2, release_tp=2, catalog_tp=4)
        overall, subset, listed = compare_labels([matched, dict(matched, positiveGroups=1), creator])
        self.assertEqual(overall[1:], (2, 2, 0, 0, 0, 2, 0))
        self.assertEqual(subset[1:], (1, 1, 0, 0, 0, 1, 0))
        self.assertEqual(listed[1:], (1, 0, 1, 0, 0, 0, 1))

    def test_archived_evidence_and_application_choice(self):
        result = verify(CATALOG, ROOT)
        self.assertEqual(result, dict(choice='incumbent', labels=['effect:siren', 'source:drums'],
                                      vocabulary=172, cohorts=34))
        with (CATALOG / 'coverage.csv').open(newline='') as f:
            counts = list(csv.DictReader(f))
        self.assertEqual(len(counts), 172)
        for row in counts:
            self.assertTrue(any(int(row['test_' + k]) for k in ('recorded', 'creator')), row['key'])

    def test_short_slices_and_producer_comparisons_remain_separate(self):
        cohorts = load(CATALOG / 'results.json')['cohorts']
        for panel, size in (('eval', 72), ('transfer', 98)):
            shots = cohorts[panel]['oneShots']
            self.assertEqual(shots['clips'], size)
            self.assertLessEqual(shots['groups'], size)
            self.assertEqual(len(shots['labels']), 61)
            for intervals in (shots['paired'], shots['original44Paired']):
                entry = intervals['release-before']
                self.assertEqual(entry['groups'], shots['groups'])
                self.assertEqual(entry['draws'], 2000)
                low, high = entry['difference95']['recall']
                self.assertTrue(-1 <= low <= high <= 1)
        controls = cohorts['producer-test']
        self.assertEqual((controls['groups'], controls['clips']), (4, 42))
        self.assertTrue(all(interval is None for interval in controls['paired'].values()))
        self.assertEqual(controls['scores']['release']['positives'], 20)
        self.assertEqual(controls['scores']['release']['negatives'], 22)

    def test_no_reassigning_or_omitting_sessions(self):
        datasets = load(CATALOG / 'results.json')['cohorts']
        sessions = load(CATALOG / 'sessions.json')
        check_sessions(sessions, datasets)
        sessions['hits']['clips'] -= 1
        sessions['dev-hits']['clips'] += 1
        with self.assertRaisesRegex(ValueError, 'session size'):
            check_sessions(sessions, datasets)
        with self.assertRaisesRegex(ValueError, 'cohort'):
            check_sessions(sessions, {k: d for k, d in datasets.items() if k != 'test-solo'})

    def test_bad_counts_and_bogus_creator_negatives_fail(self):
        datasets = load(CATALOG / 'results.json')['cohorts']
        with (CATALOG / 'tags.csv').open(newline='') as f:
            rows = list(csv.DictReader(f))
        row = next(r for r in rows if r['dataset'] == 'extra-test')
        for wrong in (dict(catalog_fp='0'), dict(before_fn=''), dict(positiveGroups='0'),
                      dict(incumbent_tp='1'), dict(split='dev'), dict(catalog_tp='-1')):
            with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                parse_counts([{**row, **wrong}], datasets, {row['key']})
        with self.assertRaisesRegex(ValueError, 'repeated'):
            parse_counts([row, row], datasets, {row['key']})

    def test_reference_order_ignores_prediction_quality(self):
        entries = [
            dict(dataset='synthetic-test', positives=100, negatives=100, catalog_tp=100),
            dict(dataset='extra-test', positives=50, negatives=0, catalog_tp=50),
            dict(dataset='orchestra-test', positives=5, negatives=5, catalog_tp=0),
        ]
        self.assertEqual(sorted(entries, key=rank_reference), entries[::-1])


if __name__ == '__main__':
    unittest.main()
