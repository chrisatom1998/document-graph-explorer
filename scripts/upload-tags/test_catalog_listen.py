"""The full catalog is not a closed-world truth set. These checks need no audio assets."""
import io
import unittest
import wave
from pathlib import Path

from catalog_listen import SETS, anonymous, batch_codes, load, parts, validate_batch

REPORTS = Path(__file__).resolve().parents[2] / 'docs/evaluations/upload-accuracy-2026-12-13/catalog'


class TestListen(unittest.TestCase):
    def test_output_is_anonymous_and_does_not_clip(self):
        data = b'\xff\x7f\x00\x80' * 112
        with wave.open(io.BytesIO(anonymous(data, 44100))) as wav:
            self.assertEqual(wav.getparams()[:4], (1, 2, 44100, 224))
            self.assertEqual(wav.readframes(224), data)
        for bad in (b'', data[1:], data * 6000):
            with self.assertRaises(ValueError):
                anonymous(bad, 44100)

    def test_empty_is_a_decision(self):
        valid = {'A0001': ['supersaw'], 'A0002': []}
        validate_batch(valid, list(valid), {'supersaw'})
        for bad in [{}, {'A0001': []}, dict(valid, A0003=[]), dict(valid, A0001='supersaw'),
                    dict(valid, A0001=['supersaw', 'supersaw']), dict(valid, A0002=['wrong'])]:
            with self.assertRaises(ValueError):
                validate_batch(bad, list(valid), {'supersaw'})

    def test_groups_and_batch_limits(self):
        examples = {str(i): {'seconds': 30 if i % 4 == 0 else 8} for i in range(228)}
        groups = parts(examples)
        self.assertEqual([k for g in groups for k in g], list(examples))
        for group in groups:
            self.assertLessEqual(sum(examples[k]['seconds'] for k in group), 550)
            self.assertTrue(all(0 < len(batch) <= 5 for batch in batch_codes(group)))

    def test_sealed_input_sizes(self):
        records = load(REPORTS / 'sessions.json')
        self.assertTrue(set(records) <= set(SETS))
        for task, size in [('eval', 1402), ('transfer', 1193), ('tune', 1703),
                           ('synthetic-dev', 195), ('synthetic-test', 195), ('hits', 752), ('music', 90)]:
            self.assertEqual(records[task]['clips'], size)
            self.assertRegex(records[task]['lockSha256'], '^[0-9a-f]{64}$')
        with self.assertRaises(ValueError):
            load(REPORTS / 'sessions.json', '0' * 64)


if __name__ == '__main__':
    unittest.main()
