"""Offline checks of the complete picker experiment and its decision."""
import csv
import unittest
from pathlib import Path

from catalog_listen import load
from catalog_report import rank_reference
from verify_catalog import check_sessions, parse_counts, verify

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / 'docs/evaluations/upload-accuracy-2026-12-13/catalog'


class TestVerifyCatalog(unittest.TestCase):
    def test_archived_evidence_and_application_choice(self):
        result = verify(CATALOG, ROOT)
        self.assertEqual(result, dict(choice='incumbent', labels=['effect:siren', 'source:drums'],
                                      vocabulary=172, cohorts=20))
        with (CATALOG / 'coverage.csv').open(newline='') as f:
            counts = list(csv.DictReader(f))
        self.assertEqual(len(counts), 172)
        for row in counts:
            self.assertTrue(any(int(row['test_' + k]) for k in ('recorded', 'creator', 'generated')), row['key'])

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
