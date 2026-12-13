"""Keep the development candidates and their sparse test evidence separate."""
import unittest

import numpy as np

from cnvve_train import (SPLITS, holdout, one_window, partition, predict, split,
                          transfer_counts, validate)


class VocalCandidateTest(unittest.TestCase):
    def test_proxy_grouping_has_three_partitions(self):
        authors = [f'group-{n}' for n in range(200)]
        assigned = {k: split(k) for k in authors}
        self.assertEqual(set(assigned.values()), set(SPLITS))
        self.assertEqual(assigned, {k: split(k) for k in reversed(authors)})

    def test_cross_split_code_and_matching_vectors(self):
        rows = [dict(id=t, split=t, artist=t, seconds=.9) for t in SPLITS]
        features = {r['id']: {'embedding': np.eye(1, 512, i).ravel()} for i, r in enumerate(rows)}
        self.assertEqual(validate(rows, features)[0].shape, (3, 512))
        rows[1]['artist'] = rows[0]['artist']
        with self.assertRaisesRegex(ValueError, 'source code'):
            validate(rows, features)
        rows[1]['artist'] = rows[1]['id']
        features[rows[0]['id']] = features[rows[2]['id']]
        with self.assertRaisesRegex(ValueError, 'Repeated vector'):
            validate(rows, features)

    def test_ambiguous_and_other_splits_are_not_negatives(self):
        rows = [dict(artist='one', split='train', seconds=.2, labels=labels)
                for labels in ({'cat:vocal hum': 1}, {}, {'cat:vocal hum': 0})]
        rows.append(dict(rows[2], artist='two', split='validation'))
        data, truth, short, _, x = partition(rows, np.eye(4), 'vocal hum', 'train')
        self.assertEqual(data, [rows[0], rows[2]])
        self.assertEqual(truth.tolist(), [True, False])
        self.assertEqual(short.tolist(), [True, True])
        self.assertEqual(x.tolist(), np.eye(4)[[0, 2]].tolist())

    def test_failed_and_non_one_shot_heads(self):
        short = np.array([True, False])
        windows = one_window(np.ones((2, 1)))
        self.assertEqual(predict(None, windows, short).tolist(), [False, False])
        head = {'weights': [2], 'bias': 0, 'threshold': .8}
        self.assertEqual(predict(head, windows, short).tolist(), [False, True])
        self.assertEqual(predict(dict(head, oneShot=True), windows, short).tolist(), [True, True])

    def test_internal_proxy_and_vocal_confusions_are_separate(self):
        data = [dict(category=k) for k in ('psst', 'hush', 'proxy', 'proxy')]
        scores = holdout(data, np.array([False, True, False, False]), np.array([True, True, True, False]),
                         np.array(['a', 'b', 'c', 'd']), np.array([True, True, False, True]))
        self.assertEqual(scores['vocalFalseAlarms'], {'psst': 1})
        self.assertEqual(scores['vocal']['tp'], 1)
        self.assertEqual(scores['combined']['fp'], 2)
        self.assertEqual(scores['proxy']['shortFP'], 0)
        self.assertNotIn('f1', scores['proxy'])

    def test_creator_tags_are_positive_only(self):
        data = [dict(id='p', artist='one', labels={'hum': 1}), dict(id='x', artist='two', labels={})]
        estimates = {'p': False, 'x': True}
        self.assertIsNone(transfer_counts(data, estimates, 'shush'))
        result = transfer_counts(data, estimates, 'hum')
        self.assertNotIn('fp', result)
        self.assertNotIn('f1', result)
        self.assertEqual(result['fn'], 1)
        data[1]['labels']['hum'] = 0
        self.assertEqual(transfer_counts(data, estimates, 'hum')['fp'], 1)


if __name__ == '__main__':
    unittest.main()
