"""Unit tests on tiny invented presence / absence tables. No external media."""
import unittest

from catalog_score import (choose_policy, combine, count, coverage, narrowed,
                           pick_label, score_rows, short_subset, summarize, tag_rows)


def row(tp, fp=2, support=10):
    return dict(tp=tp, fp=fp, fn=support - tp, positives=support, negatives=12, positiveGroups=5)


def cohort():
    table = dict(before=row(3, 4), release=row(4), incumbent=row(5), selected=row(7), catalog=row(6))
    return {'scores': table, 'original44': table.copy()}


class TestCatalogScore(unittest.TestCase):
    def test_sparse_truth_never_counts_unknown_as_absence(self):
        rows = [dict(id='a', artist='1', labels={'a': 1, 'b': 0}),
                dict(id='b', artist='1', labels={'b': 0})]
        predictions = {'a': {'a', 'b', 'c'}, 'b': {'a', 'd'}}
        result = count(rows, predictions)
        self.assertEqual(len(result['groupCounts']), 1)
        totals = summarize(result)
        self.assertEqual(totals['macroF1'], 1)
        self.assertEqual(totals['measured'], 1)
        self.assertEqual(totals['fp'], 1)
        self.assertEqual(totals['tp'], 1)
        self.assertEqual(totals['unknownPredictions'], 3)
        with self.assertRaises(ValueError):
            summarize(result, weak=True)
        with self.assertRaises(ValueError):
            count(rows, {'a': set()})
        with self.assertRaises(ValueError):
            narrowed(rows, {'before': predictions}, {'a', 'b'})

    def test_creator_tag_recovery_cannot_measure_precision(self):
        rows = [dict(id='a', split='test', artist='u1', labels={'s': 1, 't': 1})]
        guesses = {'a': {'t', 'z'}}
        info, tags = score_rows('extra-test', rows, dict.fromkeys(['before', 'release', 'catalog'], guesses), set())
        self.assertEqual(info['scores']['catalog']['recall'], 0.5)
        for k in ('precision', 'f1', 'fp', 'negatives', 'falseAlarmRate'):
            self.assertNotIn(k, info['scores']['catalog'])
        table = tag_rows('extra-test', tags, info)
        self.assertIsNone(table[0]['catalog_fp'])
        self.assertIsNone(info['paired']['catalog-release'])
        inventory = {'labels': [dict(key=k, group='production', primary=False, automatic=True,
                                     signal=False, hidden=False) for k in ('s', 'u')]}
        a, b = coverage(table, inventory)
        self.assertEqual(a['test_creator'], 1)
        self.assertEqual(a['test_pairedRecorded'], '')
        self.assertEqual(b['test_creator'], 0)

    def test_selection_uses_positive_uploaders_and_both_baselines(self):
        options = dict(release=row(2), catalog=row(3), incumbent=row(3))
        self.assertTrue(pick_label('effect:kick', options))
        self.assertFalse(pick_label('effect:phone ring', options))
        for field, value in [('positives', 4), ('negatives', 4), ('positiveGroups', 4), ('fp', 3)]:
            changed = dict(options, catalog=dict(options['catalog'], **{field: value}))
            self.assertFalse(pick_label('effect:kick', changed))
        self.assertFalse(pick_label('effect:kick', dict(options, release=row(3))))
        self.assertFalse(pick_label('effect:kick', dict(options, incumbent=row(4))))
        self.assertEqual(combine({'a', 'b'}, {'c', 'd'}, {'b', 'd'}), {'a', 'd'})

    def test_strict_uploaders_are_a_subset_of_short_samples(self):
        rows = [dict(id='1', seconds=2.25, artist='a', split='test', strict=True, labels={'f': 1, 't': 0}),
                dict(id='2', seconds=.5, artist='b', split='test', strict=False, labels={'f': 1, 't': 1})]
        decisions = dict.fromkeys(('before', 'release', 'catalog'), {'1': {'f', 't'}, '2': set()})
        subset = short_subset(rows, decisions, {'f'})
        self.assertEqual(subset['clips'], 1)
        self.assertEqual(subset['scores']['catalog']['fp'], 1)
        self.assertEqual(subset['original44']['catalog']['fp'], 0)
        self.assertEqual(subset['original44']['release']['recall'], 1)
        with self.assertRaisesRegex(ValueError, 'subset'):
            short_subset(rows[:1], decisions, {'f'})
        with self.assertRaisesRegex(ValueError, 'scope'):
            short_subset([rows[0], dict(rows[1], seconds=2.251)], decisions, {'f'})

    def test_one_shots_by_original_duration_and_uploader(self):
        rows = [dict(id=str(i), seconds=sec, artist='a', split='test', labels={'f': 1, 't': 0})
                for i, sec in enumerate((.05, 2.25, 2.25 + 1 / 48000))]
        decisions = dict.fromkeys(('before', 'release', 'catalog'), {'0': set(), '1': {'f', 't'}, '2': {'f'}})
        for name in ('eval', 'transfer'):
            subset = short_subset(rows, decisions, {'f'}, name)
            self.assertEqual((subset['clips'], subset['groups']), (2, 1))
            self.assertEqual(subset['scores']['release']['recall'], .5)
            self.assertEqual(subset['scores']['catalog']['fp'], 1)
            self.assertEqual(subset['original44']['catalog']['fp'], 0)
            self.assertEqual({r['dataset'] for r in subset['labels']}, {name})
        for seconds in (0, -1, float('nan'), 31):
            with self.assertRaisesRegex(ValueError, 'scope'):
                short_subset([dict(rows[0], seconds=seconds), *rows[1:]], decisions, {'f'}, 'eval')
        with self.assertRaisesRegex(ValueError, 'scope'):
            short_subset(rows, decisions, {'f'}, 'tune')

    def test_guards_and_tie_break(self):
        d, a, b = cohort(), cohort(), cohort()
        self.assertEqual(choose_policy(d, a, b), 'selected')
        d['scores']['catalog'] = row(9)
        self.assertEqual(choose_policy(d, a, b), 'catalog')
        a['scores']['catalog'] = row(9, 4)
        self.assertEqual(choose_policy(d, a, b), 'selected')
        b['scores']['selected'] = row(5)
        self.assertEqual(choose_policy(d, a, b), 'incumbent')
        a['scores']['catalog'] = row(9, 3)
        a['original44']['catalog'] = row(4)
        self.assertEqual(choose_policy(d, a, b), 'incumbent')


if __name__ == '__main__':
    unittest.main()
