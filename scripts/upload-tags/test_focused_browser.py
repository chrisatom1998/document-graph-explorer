"""The focused browser check is selected by reference support and uploaders only."""
import json
import tempfile
import unittest
from pathlib import Path

from astra import digest
from focused_browser import group, read_manifest, select


def rows():
    def row(i):
        return dict(id=str(i), artist=str(i // 2), labels={
            'cat:siren': 'present' if i < 20 else 'absent',
            'cat:drums': 'present' if 20 <= i < 100 else 'absent',
        })
    return [row(i) for i in range(220)]


class TestFocusedBrowser(unittest.TestCase):
    def test_all_sirens_and_balanced_controls_without_reused_ids(self):
        pool = rows()
        prior = {group(pool[i]) for i in (1, 30, 130)}
        chosen = select(pool, {'20', '100'}, prior)
        self.assertEqual(len(chosen), 80)
        self.assertEqual(len({r['id'] for r in chosen}), 80)
        self.assertEqual(sum(r['labels']['cat:drums'] == 'present' for r in chosen), 20)
        self.assertTrue(all(r in chosen for r in pool[:20]))
        other = [r for r in chosen if r not in pool[:20]]
        self.assertEqual(len(set(group(r) for r in other) - prior), 60)
        self.assertTrue({'20', '100'}.isdisjoint(r['id'] for r in chosen))

    def test_reordering_and_unrelated_information_never_change_selection_or_order(self):
        pool = rows()
        expected = [r['id'] for r in select(pool, set(), set())]
        altered = [dict(row, name='siren.wav', prediction='drums') for row in reversed(pool)]
        self.assertEqual([r['id'] for r in select(altered, set(), set())], expected)

    def test_reject_ambiguous_or_unavailable_panel(self):
        pool = rows()
        for items, excluded in [(pool[1:], set()), (pool, {'1'}), (pool + pool[:1], set()), (pool[:100], set())]:
            with self.assertRaises(ValueError):
                select(items, excluded, set())
        pool[0]['labels']['cat:drums'] = 'present'
        with self.assertRaises(ValueError):
            select(pool, set(), set())

    def test_manifest_must_match_the_frozen_input_even_with_a_new_checksum(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            manifest = {'clips': []}
            raw = json.dumps(manifest, separators=(',', ':'))
            (folder / 'manifest.json').write_text(json.dumps(manifest, indent=2))
            (folder / 'manifest.sha256').write_text(digest(raw.encode()) + '\n')
            self.assertEqual(read_manifest(folder, digest(raw.encode())), manifest)
            with self.assertRaises(ValueError):
                read_manifest(folder, 'wrong')


if __name__ == '__main__':
    unittest.main()
