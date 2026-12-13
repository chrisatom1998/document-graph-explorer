"""Offline checks for the aggregate-only foley head."""
import base64
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

import assemble
import foley_training as ft


class FoleyTrainingTests(unittest.TestCase):
    def test_clusters_are_disjoint_deterministic_averages(self):
        # Include an orphan and ties. Every clip must enter exactly one aggregate.
        x = np.eye(11, 512)
        groups, centers = ft.clusters(x)
        self.assertEqual(groups, ft.clusters(x)[0])
        self.assertEqual(sorted(i for g in groups for i in g), list(range(len(x))))
        self.assertTrue(all(len(g) >= 3 for g in groups))
        np.testing.assert_allclose(centers, ft.unit([x[g].mean(0) for g in groups]))
        self.assertEqual(ft.encode(centers), ft.encode(ft.clusters(x)[1]))
        self.assertEqual(len(base64.b64decode(ft.encode(centers))), 512 * len(groups))
        with self.assertRaisesRegex(ValueError, 'three clips'):
            ft.clusters(x[:2])

    def test_top_two_signed_int8_cosines_per_window_then_clip_max(self):
        bank = -np.eye(3, 512)
        windows = np.array([bank[0], bank[1], (bank[0] + bank[1]) / np.sqrt(2), bank[2]])
        score = ft.scores(ft.encode(bank), windows, np.array([0, 0, 1, 1]), 3)
        # Different windows cannot supply the two neighbours. Clip 2 is silent.
        np.testing.assert_allclose(score, [.5, 1 / np.sqrt(2), 0])
        with self.assertRaisesRegex(ValueError, 'Too few'):
            ft.scores(ft.encode(bank[:1]), windows, np.arange(4), 4)

    def test_agreement_requires_both_signals_and_respects_track_length(self):
        weak = ft.tagger_max(dict(tagger=[dict(scores=[.01])], tail=dict(scores=[.15])), 0)
        self.assertEqual(weak, .15)
        with self.assertRaisesRegex(ValueError, 'tagger'):
            ft.tagger_max(dict(tagger=[dict(scores=[np.nan])]), 0)
        seconds = np.array([1., 2.25, 3., 30., 30.01])
        metrics = ft.measure(np.ones(5, bool), np.array(list('abcde')), seconds <= 2.25, seconds,
                             np.array([.70, .80, .69, .70, .99]), np.array([weak, .14, .90, .90, .90]))
        self.assertEqual(metrics['all']['both']['tp'], 2)
        self.assertEqual(metrics['all']['agreement10']['tp'], 3)
        self.assertEqual(metrics['all']['prior']['tp'], 2)
        self.assertEqual(metrics['oneShot']['both']['tp'], 1)
        self.assertEqual(metrics['longer']['head']['tp'], 1)
        self.assertFalse(ft.eligible(metrics))

    def test_fit_exports_only_aggregates_and_checks_identity_and_leakage(self):
        east, north, other = np.eye(3, 512)
        x = np.repeat([.8 * east + .6 * north, .8 * east - .6 * north], 3, axis=0)
        train = [dict(id=i, artist=str(i), labels={ft.TAG: 'present'}) for i in range(6)]
        val = [dict(id=str(i), artist='v' + str(i), labels={ft.TAG: int(i < 14)}) for i in range(15)]
        windows = np.array([east] * 14 + [other])
        data = (train, val, x, windows, np.arange(15), np.ones(15, int), np.arange(15) < 4, 0)
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            base = work / 'base.json'
            base.write_text(json.dumps(dict(revision='test')))
            (work / 'tagger-model').mkdir()
            (work / 'tagger-model/model.json').write_text(json.dumps(
                {'classes': [ft.TAG], 'sha256': {'model.onnx': 'deadbeef'}}))
            (work / 'cache').mkdir()
            cache = work / 'cache/tune-files.hash.00000000-deadbeef.shard-0-of-1.jsonl'
            cache.write_text(''.join(json.dumps(dict(id=str(i), duration=1 if i < 4 else 3,
                                                     tagger=[dict(scores=[.2])])) + '\n' for i in range(15)))
            with patch.object(ft, 'load', return_value=data), patch.object(ft, 'MODEL', work / 'sound-model'), \
                    patch.object(ft, 'encoder', return_value={'sha256': '00000000'}), \
                    patch.object(ft, 'LEARNED', ft.sha(base)):
                ft.fit(work, base)
                out = work / 'train-foley'
                head, = assemble.candidates(out, ft.sha(base), '00000000')
                self.assertEqual(head['centroidK'], 2)
                self.assertEqual(len(base64.b64decode(head['examples'])), 2 * 512)
                self.assertEqual(head['skipBackground'], [])
                self.assertEqual(head['cutoff'], .70)
                self.assertTrue(head['oneShot'])
                self.assertEqual(head['throughSeconds'], 30)
                windows[0] = x[0]
                with self.assertRaisesRegex(ValueError, 'Near-duplicate'):
                    ft.fit(work, base)
                cache.unlink()
                with self.assertRaisesRegex(ValueError, 'cache'):
                    ft.fit(work, base)


if __name__ == '__main__':
    unittest.main()
