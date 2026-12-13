"""Guard against interpreting missing results or differently labelled runs as improvements."""
import copy
import unittest

from compare import PARTS, bootstrap, compare, metrics


def row(tp, fp, fn, neg=9):
    return dict(tp=tp, fp=fp, fn=fn, positives=tp + fn, negatives=neg)


def sample():
    return dict(complete=True, clips=10, inputIdentity='pcm', annotationIdentity='ABC',
                mode='full', clapBackend='cpu', scope='same', reliableOnly=False,
                withNames=False, models={}, durations={}, current={
                    'source:one': {k: row(1, 2, 0) if k in ['all', 'medium'] else row(0, 0, 0, 0)
                                   for k in PARTS}})


class TestCompare(unittest.TestCase):
    def test_positives_only_macro(self):
        r = metrics([row(1, 0, 0), row(0, 1, 1), row(0, 2, 0, 10)])
        self.assertEqual(r['measured'], 2)
        self.assertEqual(r['macroF1'], .5)
        self.assertAlmostEqual(r['f1'], 2 / 6)
        self.assertAlmostEqual(r['falseAlarmRate'], 3 / 28)

    def test_undefined_and_zero(self):
        self.assertIsNone(metrics([row(0, 0, 1)])['precision'])
        self.assertEqual(metrics([row(0, 0, 1)])['f1'], 0)
        self.assertIsNone(metrics([row(0, 1, 0)])['recall'])

    def test_rejects_mixed_runs(self):
        a = sample()
        for key, value in [('complete', False), ('clips', 0), ('mode', 'fast'), ('reliableOnly', True),
                           ('withNames', True), ('inputIdentity', 'other'), ('annotationIdentity', 'ABC2')]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                compare(a, dict(a, **{key: value}))

    def test_length_buckets(self):
        a = sample()
        b = copy.deepcopy(a)
        for k in ('all', 'medium'):
            b['current']['source:one'][k] = row(1, 0, 0)
        summary, rows = compare(a, b)
        self.assertEqual(list(summary), ['all', 'medium'])
        self.assertEqual(rows[0]['before_f1'], .5)
        self.assertEqual(rows[0]['after_f1'], 1)

    def test_paired_resampling(self):
        a = {'groupCounts': [row(1, 2, 0)] * 25}
        b = {'groupCounts': [row(1, 0, 0)] * 25}
        self.assertEqual(bootstrap(a, b, 121)['difference95']['f1'], [.5, .5])
        with self.assertRaises(ValueError):
            bootstrap(a, {'groupCounts': [row(0, 0, 0)] * 25})


if __name__ == '__main__':
    unittest.main()
