"""Construction checks for matched procedural audio probes."""
import importlib.util
import json
from pathlib import Path
import unittest

import numpy as np

from catalog_synthetic import RATE, RECIPES, SPLITS, key, quantize, reference, render


class TestProbes(unittest.TestCase):
    def test_references_are_sparse_and_have_known_contrasts(self):
        by_design = {name: reference(name, yes, no) for name, yes, no in RECIPES}
        self.assertEqual(len(by_design), 39)
        positives, negatives = ({k[4:] for row in by_design.values() for k, v in row.items() if v == value}
                                for value in [1, 0])
        catalog = Path(__file__).resolve().parents[2]/'src/audio/djCatalog.json'
        labels = json.loads(catalog.read_text())['categories']
        self.assertTrue((positives | negatives) <= {r['label'] for r in labels})
        self.assertEqual(len(positives), 76)
        self.assertTrue(positives <= negatives)
        self.assertEqual(negatives - positives, {'voice', 'vocal chops'})
        self.assertEqual(sum(r['label'] in positives for r in labels if r['group'] == 'character'), 30)
        self.assertNotIn('cat:synth lead', by_design['crush'])
        for effect, tag in [('wet', 'reverberant'), ('crush', 'bitcrushed'), ('chorus', 'chorused'),
                            ('flange', 'flanged'), ('sweep', 'filtered'), ('stop', 'record stop')]:
            self.assertEqual(by_design['clean']['cat:' + tag], 0)
            self.assertEqual(by_design[effect]['cat:' + tag], 1)
        with self.assertRaises(ValueError):
            reference('clean', 'dry', 'dry')

    def test_session_split_and_keys(self):
        self.assertFalse(set(SPLITS['dev']) & set(SPLITS['test']))
        uids = {key(session, design)[:24] for sessions in SPLITS.values() for session in sessions
                for design, *_ in RECIPES}
        self.assertEqual(len(uids), 390)

    def test_signal_guards_and_headroom(self):
        for bad in [np.zeros(RATE), np.full(RATE, np.nan), np.ones((RATE, 2)), np.arange(50)]:
            with self.assertRaises(ValueError):
                quantize(bad)
        pcm = quantize(np.arange(RATE))
        self.assertEqual(pcm.dtype, np.dtype('<i2'))
        self.assertTrue(29000 < np.max(np.abs(pcm)) < 30000)

    @unittest.skipUnless(importlib.util.find_spec('scipy'), 'rendering requires SciPy')
    def test_every_recipe_is_distinct_and_matched(self):
        signals = render(0)
        self.assertEqual(set(signals), {name for name, *_ in RECIPES})
        self.assertEqual(len({quantize(x).tobytes() for x in signals.values()}), len(RECIPES))
        for a, b in [('rise', 'fall'), ('crash', 'reverse')]:
            np.testing.assert_array_equal(signals[a], signals[b][::-1])
        # The rest after the last chord gives a clear dry/wet comparison.
        self.assertLess(np.max(np.abs(signals['clean'][-RATE//2:])), 1e-6)
        self.assertGreater(np.max(np.abs(signals['wet'][-RATE//2:])), 1e-3)


if __name__ == '__main__':
    unittest.main()
