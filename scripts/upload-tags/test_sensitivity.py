"""Post-hoc diagnostics must not modify the scored observations or either model."""
import unittest

from astra import LABELS, MODEL
from compare_astra import MERGES
from sensitivity import guitar_parent, prior_recordings, subsets, summarize


class TestSensitivity(unittest.TestCase):
    def test_pinned_october_manifests(self):
        prior = prior_recordings()
        self.assertEqual(len(prior), 1322)
        self.assertEqual(len(set(prior.values())), 903)

    def test_an_unseen_recording_can_still_have_a_prior_uploader(self):
        rows = [dict(id='1', artist='freesound-user:alice'), dict(id='2', artist='freesound-user:ALICE '),
                dict(id='3', artist='freesound-user:bob')]
        self.assertEqual(subsets(rows, {'1': 'alice'}), (rows[1:], rows[2:]))
        with self.assertRaises(ValueError):
            subsets(rows, {'1': 'bob'})
        with self.assertRaises(ValueError):
            subsets([dict(id='1', artist='freesound-user:')], {})

    def test_bass_implies_parent_only_in_the_hypothetical_direction(self):
        labels = ['bass guitar', 'kick']
        self.assertEqual(guitar_parent(labels), {'bass guitar', 'guitar', 'kick'})
        self.assertEqual(labels, ['bass guitar', 'kick'])
        self.assertEqual(guitar_parent({'guitar'}), {'guitar'})
        self.assertEqual(guitar_parent({'bass'}), {'bass'})
        self.assertEqual(guitar_parent(['bass guitar', 'guitar']), {'bass guitar', 'guitar'})

    def test_all_systems_gain_or_lose_on_the_same_unchanged_references(self):
        names = set(LABELS).union(*MERGES.values())
        positive = {'cat:' + label: int(label in ('bass guitar', 'guitar')) for label in names}
        rows = [dict(id='x', artist='a', labels=positive), dict(id='y', artist='b', labels=dict.fromkeys(positive, 0))]
        keys = {'source:guitar': 'guitar', 'source:bass guitar': 'bass guitar'}
        seconds = {'x': 8, 'y': 12}
        predictions = {'release': {'x': {'bass guitar'}, 'y': set()},
                       MODEL: {'x': ['guitar'], 'y': ['bass guitar']}}
        adjusted = summarize(rows, seconds, keys, predictions, propagate=True)
        base = summarize(rows, seconds, keys, predictions)
        self.assertEqual(adjusted['scores']['release']['tp'], 2)
        self.assertEqual(base['scores']['release']['tp'], 1)
        self.assertEqual(adjusted['scores'][MODEL]['fp'], 2)
        self.assertEqual(base['scores'][MODEL]['fp'], 1)
        self.assertEqual(adjusted['scores'][MODEL]['fn'], 1)
        self.assertIsNone(adjusted['astraVsRelease'])


if __name__ == '__main__':
    unittest.main()
