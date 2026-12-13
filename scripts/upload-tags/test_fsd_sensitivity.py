"""Guard the optional reference changes and their aggregate-only verification."""
from copy import deepcopy
import unittest

from catalog_listen import load
from catalog_score import ARCHIVE
from fsd_sensitivity import augment, score, shifted, verify

RESULT = ARCHIVE / 'fsd-sensitivity.json'
WATER = 'effect:water ambience'
AMBIENCE = 'effect:ambience'
FOLEY = 'source:foley'


class ReferenceSensitivity(unittest.TestCase):
    def setUp(self):
        self.inventory = load(ARCHIVE / 'inventory.json')

    def test_positive_aliases_parent_and_deduplication(self):
        classes = {'1': {'Splash_and_splatter', 'Chink_and_clink', 'Slam', 'Tabla'},
                   '2': {'Knock', 'Splash_and_splatter'}}
        rows = [dict(id='fsd50k-eval:1', labels={WATER: 0, AMBIENCE: 0, FOLEY: 0, 'source:percussion': 0}),
                dict(id='fsd50k-eval:2', labels={WATER: 1, AMBIENCE: 1, FOLEY: 1})]
        original = deepcopy(rows)
        updated, changes, clips = augment(rows, classes, self.inventory)
        self.assertEqual(rows, original)
        self.assertEqual(clips, 1)
        self.assertEqual(changes, {WATER: 1, AMBIENCE: 1, FOLEY: 1, 'source:percussion': 1})
        self.assertTrue(all(v == 1 for v in updated[0]['labels'].values()))
        self.assertEqual(updated[1], rows[1])

    def test_unknowns_existing_positives_and_unrelated_parents_do_not_change(self):
        rows = [dict(id='fsd50k-eval:1', labels={'effect:clap': 1, 'source:drums': 0}),
                dict(id='fsd50k-eval:2', labels={WATER: 1, FOLEY: 1, AMBIENCE: 1})]
        classes = {'1': {'Splash_and_splatter', 'Knock', 'Music', 'Clapping'}, '2': set()}
        updated, changes, clips = augment(rows, classes, self.inventory)
        self.assertEqual((updated, changes, clips), (rows, {}, 0))
        for uid in ('fsd50k-dev:1', 'fsd50k-eval:3'):
            with self.assertRaisesRegex(ValueError, 'source'):
                augment([dict(rows[0], id=uid)], classes, self.inventory)

    def test_development_references_require_an_explicit_split(self):
        row = dict(id='fsd50k-dev:1', labels={WATER: 0})
        classes = {'1': {'Splash_and_splatter'}}
        updated, counts, clips = augment([row], classes, self.inventory, part='dev')
        self.assertEqual((updated[0]['labels'], counts, clips), ({WATER: 1}, {WATER: 1}, 1))
        with self.assertRaisesRegex(ValueError, 'partition'):
            augment([row], classes, self.inventory, part='unknown')

    def test_only_an_existing_negative_can_change(self):
        old = dict(tp=3, fp=2, fn=1, negatives=4)
        self.assertEqual(shifted(old, 3, 1), dict(tp=4, fp=1, fn=3))
        for added, found in [(1, 2), (3, 3), (3, 0), (2, -1), (1, True)]:
            with self.assertRaisesRegex(ValueError, 'Impossible'):
                shifted(old, added, found)
        self.assertEqual(score(old)['exactF1'], '2/3')
        self.assertIsNone(score(dict(tp=0, fp=0, fn=0))['f1'])
        self.assertEqual(score(dict(tp=0, fp=0, fn=1))['f1'], 0)

    def test_frozen_results_and_aggregate_arithmetic(self):
        report = load(RESULT)
        verify(report)
        for name, changes, unknown in [('eval', 53, 609), ('transfer', 33, 183)]:
            cohort = report['cohorts'][name]
            self.assertEqual((cohort['changedReferences'], cohort['unknownPairs']), (changes, unknown))
        for field, message in [('changedReferences', 'change counts'), ('unknownPairs', 'coverage'),
                               ('changedClips', 'aggregate seal')]:
            edited = deepcopy(report)
            edited['cohorts']['eval'][field] += 1
            with self.assertRaisesRegex(ValueError, message):
                verify(edited)
        edited = deepcopy(report)
        edited['cohorts']['eval']['changes'][WATER]['scores']['catalog']['alternative']['fp'] += 1
        with self.assertRaisesRegex(ValueError, 'label arithmetic'):
            verify(edited)
        edited = deepcopy(report)
        edited['cohorts']['transfer']['overall']['release']['alternative']['exactF1'] = '1/2'
        with self.assertRaisesRegex(ValueError, 'overall arithmetic'):
            verify(edited)

    def test_different_answers_and_optional_routing(self):
        report = load(RESULT)
        report['inputs']['cohorts']['eval']['catalogAnswersSha256'] = '0' * 64
        with self.assertRaisesRegex(ValueError, 'evidence'):
            verify(report)
        report = load(RESULT)
        scores = report['cohorts']['transfer']['changes'][FOLEY]['scores']
        scores['incumbent'] = scores['catalog']
        with self.assertRaisesRegex(ValueError, 'routing'):
            verify(report)


if __name__ == '__main__':
    unittest.main()
