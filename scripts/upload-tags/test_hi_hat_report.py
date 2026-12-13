"""Guard the independent trial, sparse decisions and the incremental precision floor."""
from copy import deepcopy
from pathlib import Path
import unittest

from hi_hat_report import HAT, KINDS, load, proposed, screen, summarize, verify

RESULT = Path(__file__).resolve().parents[2] / 'docs/evaluations/upload-accuracy-2026-12-13/hi-hat.json'


class HiHatTrial(unittest.TestCase):
    def test_evidence_boundaries_and_other_predictions(self):
        prior = {'cymbal', 'snare'}
        for score, vote in [(0., .01), (.866999, .01), (.99, .02), (1., 1.)]:
            self.assertEqual(proposed(prior, score, vote), prior)
        self.assertEqual(proposed(prior, .867, .01999), {HAT, *prior})
        self.assertEqual(proposed(prior, .9, 0.), {HAT, *prior})
        self.assertNotIn(HAT, prior)
        for bad in (-.01, 1.1, float('nan')):
            with self.assertRaises(ValueError):
                proposed(prior, bad, .01)

    def test_minimum_new_matches_are_from_different_sources(self):
        cohort = {HAT: dict(release=dict(f1=.8), trial=dict(f1=.81))}
        data = {k: deepcopy(cohort) for k in KINDS}
        row = dict(release=dict(tp=1, fp=1), trial=dict(tp=5, fp=2))
        self.assertFalse(screen(data, {'one': row})['passesKitTest'])
        authors = {'one': row, 'two': deepcopy(row)}
        self.assertTrue(screen(data, authors)['passesKitTest'])
        authors['two']['trial']['fp'] = 3
        self.assertFalse(screen(data, authors)['passesKitTest'])
        authors['two']['trial']['fp'] = 2
        data['electronic'][HAT]['trial']['f1'] = .79
        self.assertFalse(screen(data, authors)['passesKitTest'])

    def test_unjudged_pairs_do_not_count_as_absent(self):
        rows = [dict(id='a', labels={'cat:snare': 1}), dict(id='b', labels={'cat:clap': 1})]
        stats = summarize(rows, {'a': [], 'b': ['snare']}, 'snare')
        self.assertEqual((stats['tp'], stats['fp'], stats['fn'], stats['negatives']), (0, 0, 1, 0))

    def test_archived_screen_and_creator_counts(self):
        data = load(RESULT)
        verify(data)
        self.assertFalse(data['test']['passesKitTest'])
        data['test']['passesKitTest'] = True
        with self.assertRaisesRegex(ValueError, 'trial decision'):
            verify(data)
        data = load(RESULT)
        data['hiHatByCreator']['DrumGizmo']['before']['tp'] -= 1
        with self.assertRaisesRegex(ValueError, 'creator counts'):
            verify(data)
