"""The offline viewer must stay in sync with the primary reference tables."""
import json
import unittest

from label_explorer import ARCHIVE, START, END, pack, updated


class TestExplorer(unittest.TestCase):
    def test_published_catalog(self):
        rows = pack(ARCHIVE)
        html = (ARCHIVE / 'explorer.html').read_text(encoding='utf-8')
        self.assertEqual(updated(html, rows), html, 'Run label_explorer.py --write')
        self.assertEqual(len(rows), 172)
        self.assertEqual(sum(r['original'] for r in rows), 44)
        self.assertEqual(sum(r['hidden'] for r in rows), 34)
        self.assertEqual([r['name'] for r in rows if r['optional']], ['drums', 'siren'])
        has_uploads = (ARCHIVE / 'upload-results.json').exists()
        for row in rows:
            self.assertEqual(row['browser'] is not None, has_uploads)
        for key in ['replay', 'browser'] if has_uploads else ['replay']:
            self.assertEqual(sum(bool(r[key][1]) for r in rows), 116)
            for row in rows:
                pos, neg, groups, *counts = row[key]
                self.assertTrue(0 < groups <= pos)
                self.assertEqual(len(counts), 6)
                self.assertTrue(all(0 <= tp <= pos for tp in counts[::2]))
                for fp in counts[1::2]:
                    if neg:
                        self.assertTrue(0 <= fp <= neg)
                    else:
                        self.assertIsNone(fp, 'No negatives does not mean zero wrong predictions')

    def test_script_breakout_and_idempotent_replacement(self):
        rows = [{'name': '</script><script>bad()</script>', 'unicode': 'a < b & c\u2028'}]
        html = updated('before' + START + 'old' + END + 'after', rows)
        self.assertEqual(html.count(END), 1)
        self.assertEqual(json.loads(html.split(START)[1].split(END)[0]), rows)
        self.assertEqual(html, updated(html, rows))
        for invalid in ('', START, START + END + START):
            with self.assertRaises(ValueError):
                updated(invalid, rows)


if __name__ == '__main__':
    unittest.main()
