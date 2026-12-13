"""Offline tests for sustained synthesizer fitting and screening."""
import importlib.util
import io
import unittest
import wave
from unittest.mock import patch

import numpy as np

import phrase_training as pt


def records():
    for name in ('bass_synthetic_100', 'organ_electronic_200', 'guitar_acoustic_300'):
        for pitch in (55, 59, 62, 62):
            item = dict(instrument=name, pitch=pitch, name=f'{name}-{pitch}-100', sourceSha256='source')
            yield item, np.full(2 * pt.notes.RATE, pitch, dtype='<i2').tobytes()


class PhraseTrainingTests(unittest.TestCase):
    @patch.object(pt.notes, 'reserved', return_value=False)
    def test_deterministic_balanced_pairs_and_full_duration(self, _reserved):
        examples = list(records())
        pools = pt.groups(examples)
        self.assertEqual(pools, pt.groups(reversed(examples)))
        self.assertTrue(all(len(group) == 3 for group in pools.values()))
        specs = list(pt.choose(pools))
        self.assertEqual([s[0] for s in specs], ['solo'] * 3 + ['mixed'] * 2)
        self.assertEqual(specs[-1][1], specs[-2][1])
        result = [pt.render(pools, *spec) for spec in specs]
        self.assertEqual([r['synth'] for r, _ in result[-2:]], [True, False])
        for row, data in result:
            with wave.open(io.BytesIO(data)) as wav:
                self.assertEqual(wav.getparams()[:4], (1, 2, pt.notes.RATE, 10 * pt.notes.RATE))
            self.assertEqual(len(row['sha256']), 64)
            self.assertEqual(len(row['notes']) * row['step'], 10)

    @patch.object(pt.notes, 'reserved', return_value=True)
    def test_excludes_reserved_and_non_validation_splits(self, _reserved):
        with self.assertRaisesRegex(ValueError, 'Reserved'):
            pt.groups(records())
        with self.assertRaisesRegex(ValueError, 'development'):
            pt.validation_rows(None, 'other', [])

    def test_silence_is_scored_as_absence_and_tail_only_counts_for_agreement(self):
        vector = [1.] + [0.] * 511
        base = dict(group='g', labels={pt.KEY: 1}, tagger=[dict(scores=[.02])])
        rows = [dict(base, id='a', clap=[dict(embedding=None)]),
                dict(base, id='b', clap=[dict(embedding=vector)], tail=dict(scores=[.7]))]
        data = pt.validation_features(rows, 0)
        cohorts = {'c': data}
        r = pt.measure(cohorts, pt.predictions(dict(weights=vector, bias=0), cohorts), .6)
        self.assertEqual(r['c']['both']['tp'], 1)
        self.assertEqual(r['c']['head']['fn'], 1)
        data['tagger'][1] = .1
        r = pt.measure(cohorts, pt.predictions(dict(weights=vector, bias=0), cohorts), .6)
        self.assertEqual(r['c']['both']['tp'], 0)
        self.assertEqual(r['c']['head']['tp'], 1)

    def test_selection_requires_both_duration_controls_and_ignores_correlated_probes(self):
        result = {name: {'head': {'fp': 1, 'falsePositiveRate': .01}} for name in pt.FSD}
        for name in ('valid-note', 'valid-loop'):
            result[name] = {rule: dict(precision=.8, recall=.8, instruments=2, f1=.8) for rule in ('head', 'both')}
        self.assertTrue(pt.screen(result)['eligible'])
        result['valid-tail'] = {}
        result['valid-phrase'] = {}
        self.assertTrue(pt.screen(result)['eligible'])
        result['medium']['head']['falsePositiveRate'] = .02
        self.assertFalse(pt.screen(result)['eligible'])
        result['medium']['head']['falsePositiveRate'] = 0
        result['valid-loop']['both']['recall'] = .49
        self.assertFalse(pt.screen(result)['eligible'])

    def test_agreement_screen_and_actual_loop_limit_are_distinct(self):
        cohort = dict(groups=['a', 'b'], truth=np.array([True, True]), tagger=np.array([.60, .75]))
        result = pt.measure({'valid-loop': cohort}, {'valid-loop': np.array([.9, .9])}, .65)['valid-loop']
        self.assertEqual(result['both']['tp'], 2)
        self.assertEqual(result['loopAgreement']['tp'], 1)

    def test_weighting_keeps_class_totals_and_reduces_dominant_groups(self):
        names = np.array(['bass'] * 4 + ['flute', 'organ', 'FSD50K'])
        y = np.arange(len(names)) < 5
        weights = pt.example_weights(names, y, True, .25)
        self.assertAlmostEqual(weights[y].mean(), 1.)
        self.assertAlmostEqual(weights[~y].mean(), 1.)
        self.assertAlmostEqual(weights[4] / weights[0], 2.)
        self.assertAlmostEqual(weights[6] / weights[5], .25)
        np.testing.assert_equal(pt.example_weights(names, y, False, 1.), 1.)

    @unittest.skipUnless(importlib.util.find_spec('sklearn'), 'optional scikit-learn')
    def test_head_uses_unit_clap_and_leaves_one_shots_to_original(self):
        labels = np.arange(80) % 2 == 0
        x = pt.unit(np.eye(512)[labels.astype(int)])
        rows = {}
        for name in ('valid-note', 'valid-loop', *pt.FSD):
            keep = ~labels if name in pt.FSD else np.ones(len(labels), dtype=bool)
            n = int(keep.sum())
            rows[name] = dict(windows=x[keep], indices=np.arange(n), truth=labels[keep],
                              groups=[str(i) for i in range(n)], tagger=labels[keep].astype(float))
        head, selected, _ = pt.fit_models(x, labels, np.where(labels, 'synth', 'organ'), rows, 10)
        self.assertTrue(selected['eligible'])
        self.assertEqual(len(head['weights']), 512)
        self.assertEqual(head['label'], 'synthesizer')
        self.assertNotIn('oneShot', head)
        self.assertEqual(selected['metrics']['valid-note']['both']['f1'], 1)


if __name__ == '__main__':
    unittest.main()
