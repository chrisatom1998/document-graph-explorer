"""Selection cannot learn from evaluation or silently replace unrelated estimates."""
import copy
import unittest

from astra import LABELS
from astra_selection import choose, use_astra
from compare_astra import by_sound


class TestSelection(unittest.TestCase):
    def test_strict_win_and_inclusive_precision_recall_floors(self):
        local = dict(tp=1, fp=0, fn=9)
        at_bar = dict(tp=3, fp=2, fn=7)
        self.assertTrue(use_astra(local, at_bar))
        self.assertFalse(use_astra(at_bar, at_bar))
        self.assertFalse(use_astra(local, dict(tp=3, fp=3, fn=7)))
        self.assertFalse(use_astra(local, dict(tp=2, fp=0, fn=8)))
        self.assertFalse(use_astra(dict(tp=0, fp=0, fn=4), dict(tp=4, fp=0, fn=0)))
        self.assertFalse(use_astra(local, dict(tp=0, fp=0, fn=10)))

    def test_complete_paired_counts_only(self):
        a = dict(tp=0, fp=1, fn=5)
        rows = {label: dict(local=a, astra=a) for label in LABELS}
        rows['voice']['astra'] = dict(tp=5, fp=0, fn=0)
        self.assertEqual(choose(rows), ['voice'])
        for bad in [dict(tp=-1, fp=0, fn=6), dict(tp=4, fp=0, fn=0), dict(tp=5, fp=1700, fn=0)]:
            changed = copy.deepcopy(rows)
            changed['voice']['astra'] = bad
            with self.assertRaises(ValueError):
                choose(changed)
        rows.pop('kick')
        with self.assertRaises(ValueError):
            choose(rows)

    def test_no_local_alias_leakage_or_out_of_scope_additions(self):
        local = {'x': {'piano', 'voice'}, 'y': {'kick'}}
        remote = {'x': [], 'y': ['voice', 'piano']}
        self.assertEqual(by_sound(local, remote, ['voice']), {'x': {'piano'}, 'y': {'kick', 'voice'}})
        with self.assertRaises(ValueError):
            by_sound(local, remote, ['not a catalog tag'])
        with self.assertRaises(ValueError):
            by_sound(local, {}, ['voice'])
        self.assertIn('voice', local['x'])


if __name__ == '__main__':
    unittest.main()
