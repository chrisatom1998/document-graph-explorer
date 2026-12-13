"""Check physical controls without fetching recordings or invoking models."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import catalog_keys as keys
import catalog_media as media


class TestCatalogMedia(unittest.TestCase):
    def test_sparse_truth_and_shared_creator(self):
        entries = media.plan()
        self.assertEqual(media.digest(entries), media.PLAN)
        self.assertEqual(len(entries), 10)
        self.assertFalse(any('2547.wav' in r['url'] for r in entries))
        self.assertEqual(media.labels('turntable'), {'cat:vinyl crackle': 1})
        self.assertEqual(media.labels('radio'), {'cat:vinyl crackle': 0})
        self.assertEqual(media.labels('cassette'), {'cat:vinyl crackle': 0, 'cat:static noise': 0})
        self.assertEqual(media.labels('radio static'), {'cat:vinyl crackle': 0, 'cat:static noise': 1})
        self.assertEqual(media.labels('receiver'), media.labels('radio static'))
        with self.assertRaises(ValueError):
            media.labels('sweep')
        self.assertEqual(len({r['artist'] for r in entries}), 3)
        overlap = {r['artist'] for r in keys.plan()} & {r['artist'] for r in entries}
        self.assertEqual(overlap, {r['artist'] for r in entries if r['author'] == keys.AUTHOR})

    def test_static_needs_explicit_source_evidence(self):
        entry = next(r for r in media.plan() if r['library'] == 'radio static')
        page = """CC0 (public domain)<strong>Author</strong>: DenisChardonnet<br><strong>Sound number
            <meta name='description' content="Crackling by radio. When switching.">
            <strong>Length</strong>: 00:04<br>{"contentUrl":"https://bigsoundbank.com/UPLOAD/bwf-en/0313.wav"}
            <a href='/search?q=static'>#Static</a>"""
        self.assertEqual(media.notice(entry, page)['tag'], 'Static')
        for old in ('CC0', 'DenisChardonnet', '0313.wav', 'Crackling', '#Static'):
            with self.subTest(old=old), self.assertRaises(ValueError):
                media.notice(entry, page.replace(old, 'other'))

    def test_receiver_licence_and_source_match(self):
        page = f"""<meta name="dcterms.creator" content="Kresiek The Furry" />
            <meta name="description" content="This is real noise from a radio captured on a Uniden SDS100." />
            <a href='http://creativecommons.org/publicdomain/zero/1.0/'>CC0</a>
            <a href="{media.SAMPLE}">XeonFolf</a>"""
        entry = media.plan()[-1]
        self.assertEqual(media.notice(entry, page)['rate'], 8000)
        for old in ('publicdomain', 'Kresiek', 'Uniden', 'XeonFolf', 'radio_noise_loop.wav'):
            with self.subTest(old=old), self.assertRaises(ValueError):
                media.notice(entry, page.replace(old, 'other'))

    def test_8khz_and_excerpt_are_scoped_to_receiver(self):
        entries = media.plan()
        sources = {'bank': {'pages': {e['path']: dict(listedSeconds=2) for e in entries[:-1]}}}
        extra = {entries[-1]['path']: dict(listedSeconds=55, rate=8000)}
        with tempfile.TemporaryDirectory() as tmp, patch.object(keys, 'recordings') as records, \
                patch.object(keys, 'encode') as encode:
            root = Path(tmp)
            path = root / 'fixture.wav'
            path.write_bytes(b'fixture')
            records.return_value = ([path] * len(entries), media.ORIGINALS)
            encode.side_effect = [dict(sourceSeconds=p['listedSeconds'])
                                  for p in [*sources['bank']['pages'].values(), *extra.values()]]
            media.collect(root, entries, sources, expected=media.ORIGINALS, extra_pages=extra)
            calls = [c.kwargs for c in encode.call_args_list]
            self.assertEqual(calls[:-1], [dict(excerpt=None, source_rates=None)] * 9)
            self.assertEqual(calls[-1], dict(excerpt=30, source_rates=(8000,)))

    def test_changed_inputs_fail_without_downloading(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(media, 'fetch') as fetch:
            directory = Path(tmp) / 'catalog-media'
            directory.mkdir()
            media.write(directory / 'provenance.json', dict(sources={}, items=[]))
            with self.assertRaisesRegex(ValueError, 'Changed media'):
                media.prepare(Path(tmp))
            fetch.assert_not_called()
