import unittest

from instrument_controls import counts


class InstrumentControlTests(unittest.TestCase):
    def test_only_probable_negatives_and_separate_duration_bins(self):
        classes = {'a': {'Dog'}, 'b': {'Music', 'Drum_kit'}, 'c': {'Music', 'Snare_drum'},
                   'd': {'Speech_synthesizer'}, 'e': set()}
        seconds = {'a': 10, 'b': 9, 'c': 2.25, 'd': 30, 'e': 10}
        decisions = {i: ['source:synthesizer'] for i in classes}
        decisions['c'] = ['effect:synth bass']
        result = {(r['tag'], r['part']): (r['negatives'], r['alarms']) for r in counts(classes, seconds, decisions)}
        self.assertEqual(result['source:synthesizer', 'all'], (2, 1))
        self.assertEqual(result['source:synthesizer', 'medium'], (1, 1))
        self.assertEqual(result['effect:synth bass', 'oneShots'], (1, 1))

    def test_missing_decisions_cannot_be_counted_as_silence(self):
        with self.assertRaises(ValueError):
            list(counts({'a': {'Dog'}}, {'a': 10}, {}))


if __name__ == '__main__':
    unittest.main()
