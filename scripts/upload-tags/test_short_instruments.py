"""Offline tests with synthetic vectors. No training data or scikit-learn required."""
import unittest
from unittest.mock import patch

import numpy as np

import short_instruments as si


def fixture():
    return dict(version=1, kind='short-clip-heads', revision='fixture', blocks=['clapRepeat'],
                maxSeconds=2.25, clapEncoder=si.encoder()['id'], eventFeatures='event-shape-v1',
                mean=[.2] * 512, std=[.4] * 512, heads=[])


class ShortInstrumentTests(unittest.TestCase):
    def test_runtime_scaling_keeps_the_pinned_model_statistics(self):
        model = fixture()
        si.check_model(model)
        x = si.features([[3., 4.] + [0.] * 510] * 2, model)
        np.testing.assert_allclose(x[0, :3], [(3 / (5 + 1e-9) - .2) / .4, (4 / (5 + 1e-9) - .2) / .4, -.5])
        head = dict(weights=[1.] + [0.] * 511, bias=-.5)
        np.testing.assert_allclose(si.probabilities(head, x, [True, False]), [1 / (1 + np.exp(-.5)), 0])
        for bad in (dict(blocks=['clapZero']), dict(maxSeconds=2.3), dict(std=[0.] * 512), dict(clapEncoder='other')):
            with self.assertRaises(ValueError):
                si.check_model(dict(model, **bad))
        for invalid in ([[1.]], [[0.] * 512], [[float('nan')] * 512]):
            with self.assertRaises(ValueError):
                si.features(invalid, model)

    def test_fsd_training_negatives_exclude_ambiguous_music(self):
        drum = {'Bass_drum', 'Music', 'Musical_instrument', 'Percussion', 'Drum'}
        self.assertTrue(si.safe_negative(drum, 'synth bass'))
        self.assertTrue(si.safe_negative({'Clapping'}, 'synthesizer'))
        self.assertTrue(si.safe_negative({'Human_voice', 'Speech'}, 'guitar'))
        self.assertFalse(si.safe_negative({'Human_voice', 'Speech'}, 'voice'))
        self.assertFalse(si.safe_negative({'Gasp'}, 'voice'))
        self.assertFalse(si.safe_negative(drum | {'Keyboard_(musical)'}, 'synth bass'))
        self.assertFalse(si.safe_negative({'Music'}, 'flute'))
        self.assertFalse(si.safe_negative({'Mallet_percussion', 'Marimba_and_xylophone'}, 'mallet instrument'))
        self.assertFalse(si.safe_negative({'Bow', 'Piano'}, 'synthesizer'))
        self.assertFalse(si.safe_negative(set(), 'organ'))

    def test_unmapped_fsd_classes_are_not_automatically_negative(self):
        item = dict(id='x', labels={'cat:guitar': 'present'})
        self.assertEqual(si.fsd_truth(item, {'Acoustic_guitar'}, 'guitar'), 1)
        self.assertEqual(si.fsd_truth(item, {'Wind_instrument_and_woodwind_instrument'}, 'flute'), -1)
        self.assertEqual(si.fsd_truth(item, {'Clapping'}, 'flute'), 0)
        with self.assertRaisesRegex(ValueError, 'disagree'):
            si.fsd_truth(item, {'Clapping'}, 'guitar')

    @patch.object(si.notes, 'reserved', return_value=False)
    def test_splits_check_instruments_licenses_and_labels(self, reserved):
        artist = 'guitar_acoustic_900'
        labels = si.notes.annotations({'guitar', 'acoustic guitar'}, set())
        a = dict(id='nsynth:train-hit-' + artist + '-060-075', labels=labels, artist=artist,
                 instrument=artist, license=si.notes.LICENSE, seconds=2.25)
        b = dict(id='nsynth:valid-hit-guitar_acoustic_901-060-075', artist='guitar_acoustic_901', labels=labels)
        source = dict(split='train', source=si.notes.SOURCE, revision=si.notes.REVISION, seed=si.notes.SEED,
                      encoder=si.encoder(), license=si.notes.LICENSE, items=[a])
        si.validate_notes(source, dict(items=[b]))
        for change in (dict(artist=artist), dict(labels={}), dict(id='other')):
            with self.assertRaises(ValueError):
                si.validate_notes(source, dict(items=[dict(b, **change)]))
        for change in (dict(license='unknown'), dict(seconds=3.)):
            with self.assertRaises(ValueError):
                si.validate_notes(dict(source, items=[dict(a, **change)]), dict(items=[b]))
        reserved.return_value = True
        with self.assertRaises(ValueError):
            si.validate_notes(source, dict(items=[b]))

    @patch.object(si, 'cpu_rows')
    def test_cached_window_must_cover_the_recording(self, read):
        rows = [dict(id=str(i), artist='A') for i in range(3)]
        read.return_value = {
            item['id']: dict(group='A', clapAudio='file', duration=duration,
                             clap=[dict(start=0, end=duration, embedding=None if i == 1 else [1.] * 512)])
            for i, (item, duration) in enumerate(zip(rows, [2.25, .75, 2.26]))}
        subset, _, audible = si.validation_cache(None, 'tune', rows, fixture())
        self.assertEqual(len(subset), 2)
        np.testing.assert_array_equal(audible, [True, False])
        with self.assertRaises(ValueError):
            si.validation_cache(None, 'valid-hit', rows, fixture())
        read.return_value['0']['clap'][0]['end'] = 1.
        with self.assertRaises(ValueError):
            si.validation_cache(None, 'tune', rows, fixture())
        with self.assertRaises(ValueError):
            si.validation_cache(None, 'other', rows, fixture())

    def test_screen_requires_support_recall_precision_and_few_false_alarms(self):
        groups = np.arange(20) % 2
        y = np.array([1] * 10 + [0] * 10 + [1] * 2 + [0] * 200 + [-1])
        pred = np.zeros(len(y), bool)
        pred[:8] = pred[10:12] = pred[20:24] = pred[-1] = True
        none = np.zeros_like(pred)
        prior = si.metrics(y, groups, pred)
        result = si.screen(y, groups, pred, prior, none)
        self.assertTrue(result['eligible'])
        self.assertEqual(result['fsd']['unknownHits'], 1)
        self.assertEqual(result['fsd']['fp'], 2)
        for index, reason in [(0, 'support'), (12, 'precision'), (20, 'FSD recall'), (24, 'FSD false alarms')]:
            changed = pred.copy()
            changed[index] = ~changed[index]
            self.assertIn(reason, si.screen(y, groups, changed, prior, none)['reasons'])
        one = np.zeros_like(groups)
        self.assertTrue(si.screen(y, one, pred, prior, none)['eligible'])
        one[9] = 1
        self.assertIn('instrument coverage', si.screen(y, one, pred, prior, none)['reasons'])
        aliases = none.copy()
        aliases[24] = True
        merged = si.screen(y, groups, pred, prior, aliases)
        self.assertEqual(merged['withAliases']['fsd']['fp'], 3)
        self.assertFalse(merged['eligible'])

    def test_replacement_does_not_mutate_shared_scaling_or_existing_aliases(self):
        base = fixture()
        alias = dict(group='production', label='bass hit')
        old = dict(group='source', label='piano', threshold=.51)
        base['heads'] = [alias, old]
        direct = dict(group='production', label='synth bass')
        new = dict(old, threshold=.83)
        updated = si.merged(base, [new, direct])
        self.assertEqual(updated['heads'], [alias, new, direct])
        self.assertEqual(base['heads'], [alias, old])
        for key in ('mean', 'std', 'maxSeconds', 'blocks'):
            self.assertEqual(updated[key], base[key])


if __name__ == '__main__':
    unittest.main()
