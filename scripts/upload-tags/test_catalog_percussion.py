"""Offline checks of the fixed percussion selection. No model or codec required."""
from collections import Counter
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import catalog_percussion as percussion


def examples():
    return [dict(entry, seconds=1., sourceSeconds=1., cropped=False, sourceSha256=f'source{i}',
                 pcmSha256=f'pcm{i}', sha256=f'flac{i}') for i, entry in enumerate(percussion.plan())]


class TestPercussion(unittest.TestCase):
    def test_only_original_recordings_and_one_mic_position(self):
        entries = percussion.plan()
        self.assertEqual(percussion.digest(entries), percussion.PLAN)
        self.assertEqual(len(entries), 36)
        self.assertEqual(len({r['url'] for r in entries}), 36)
        for r in entries:
            self.assertRegex(r['url'], r'^https://raw\.githubusercontent\.com/[^/]+/[^/]+/[a-f0-9]{40}/')
            self.assertRegex(r['id'], r'^percussion:[a-f0-9]{20}$')
            if r['library'] == 'kit':
                self.assertEqual(r['artist'], 'orchestra:' + percussion.rank('kit')[:16])
                self.assertRegex(r['path'], r'^Samples/mid/(ride|flatride|crash|hh)/mid_.*_vl[1-4]_rr1\.flac$')
                self.assertNotIn('flatride_crash', r['path'])
                self.assertNotIn('sizzle', r['path'])
            else:
                self.assertRegex(r['path'], r'^samples/(Bongos|Darbuka)/[^/]+\.flac$')
                self.assertEqual(r['labels'], {'cat:bongo': int('/Bongos/' in r['path'])})
        self.assertEqual(Counter(r['kind'] for r in entries), {
            'bongo': 9, 'darbuka': 9, 'ride cymbal': 9, 'crash cymbal': 3, 'hi-hat': 6})

    def test_matched_positives_and_negatives_only(self):
        rows = examples()
        report = percussion.coverage(rows)
        self.assertEqual((report['groups'], report['cropped']), (2, 0))
        self.assertEqual(report['byLabel'], {
            'bongo': dict(positives=9, negatives=9), 'ride cymbal': dict(positives=9, negatives=9),
            'hi-hat': dict(positives=6, negatives=12), 'crash cymbal': dict(positives=3, negatives=15)})
        for r in rows:
            if r['library'] == 'kit':
                self.assertNotIn('cat:bongo', r['labels'])
                self.assertEqual(sum(r['labels'].values()), 1)
                self.assertEqual(r['labels']['cat:' + r['kind']], 1)
        with self.assertRaisesRegex(ValueError, 'Unexpected'):
            percussion.labels('world', 'conga')
        with self.assertRaisesRegex(ValueError, 'Unexpected'):
            percussion.labels('kit', 'sizzle')
        # The browser input must omit the library, title, path and URL.
        self.assertEqual(set(percussion.manifest(rows)['items'][0]),
                         {'id', 'artist', 'labels', 'seconds', 'cropped', 'sha256', 'pcmSha256'})

    def test_rejects_reuse_cuts_and_wrong_truth(self):
        rows = examples()
        allowed = {key for r in rows for key in r['labels']}
        percussion.check(rows, set(), allowed)
        with self.assertRaisesRegex(ValueError, 'another set'):
            percussion.check(rows, {'pcm0'}, allowed)
        for key in ('id', 'url', 'sourceSha256', 'pcmSha256'):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'Repeated ' + key):
                percussion.check([rows[0] | {key: rows[1][key]}, *rows[1:]], set(), allowed)
        for change in [dict(cropped=True), dict(seconds=.5), dict(sourceSeconds=31.)]:
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'intact'):
                percussion.check([rows[0] | change, *rows[1:]], set(), allowed)
        for change in [dict(artist='another group'), dict(labels={'cat:bongo': 0})]:
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'source or labels'):
                percussion.check([rows[0] | change, *rows[1:]], set(), allowed)

    def test_wrong_licence_or_source_stops_before_decoding(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(percussion, 'fetch', return_value=b'changed'), \
                patch.object(percussion, 'encode') as encode:
            with self.assertRaisesRegex(ValueError, 'licence'):
                percussion.notices(Path(temp))
            with self.assertRaisesRegex(ValueError, 'original files'):
                percussion.collect(Path(temp), percussion.plan())
            encode.assert_not_called()

    def test_local_verification_cannot_download(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(percussion, 'fetch') as fetch:
            work = Path(temp)
            folder = work / 'catalog-percussion'
            folder.mkdir()
            percussion.write(folder / 'provenance.json', dict(items=examples(), sources={}))
            with self.assertRaisesRegex(ValueError, 'Changed sources'):
                percussion.prepare(work)
            fetch.assert_not_called()


if __name__ == '__main__':
    unittest.main()
