"""Small, reference-only tests of browser panel sampling and integrity."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import catalog_uploads as uploads
from catalog_listen import anonymous, load
from astra import digest


def row(uid, artist, labels, seconds=1, dataset='eval'):
    return dict(id='test:' + uid, dataset=dataset, artist=artist, seconds=seconds, labels=labels,
                lock={'sha256': digest(uid.encode())})


class TestCatalogUploads(unittest.TestCase):
    def test_supplement_must_preserve_original_manifests_in_order(self):
        panels = [dict(name='p01', clips=2, dataset='eval', manifestSha256='one'),
                  dict(name='p02', clips=1, dataset='transfer', manifestSha256='two')]
        extra = dict(name='p03', clips=4, dataset='solos-test', manifestSha256='three')
        original = dict(labels=['source:mandolin'], clips=3, panels=panels)
        expanded = dict(original, clips=7, panels=[*panels, extra])
        uploads.check_prefix(expanded, original)
        for changes in [dict(clips=6), dict(labels=[]), dict(panels=[*reversed(panels), extra]),
                        dict(panels=[*panels, dict(extra, dataset='tune')]),
                        dict(panels=[dict(panels[0], manifestSha256='different'), panels[1], extra])]:
            with self.assertRaisesRegex(ValueError, 'original upload sample'):
                uploads.check_prefix(dict(expanded, **changes), original)

    def test_preference_is_by_support_and_paired_evidence(self):
        sources = {
            'freesound-test': [row(str(i), 'user', {'a': 1, 'b': 1}) for i in range(10)],
            'eval': [row('x', 'user', {'a': 1, 'c': 0}), row('y', 'other', {'a': 0, 'c': 1})],
            'transfer': [row('1', 'user', {'a': 1}), row('2', 'user', {'a': 1}), row('3', 'user', {'a': 0})]
        }
        self.assertEqual(uploads.prefer(sources), {'a': 'transfer', 'b': 'freesound-test', 'c': 'eval'})

    def test_greedy_cover_reuses_decisions_and_preserves_groups(self):
        rows = [row(str(i), str(i % 7), {'a': 1, 'b': 0}) for i in range(20)]
        rows += [row(str(i), str(i), {'a': 0, 'b': 1}) for i in range(20, 27)]
        chosen = uploads.cover(rows, {'a', 'b'}, False)
        self.assertEqual(chosen, uploads.cover(list(reversed(rows)), {'a', 'b'}, False))
        self.assertEqual(len(chosen), 10)
        for key in ['a', 'b']:
            self.assertEqual(len({r['artist'] for r in chosen if r['labels'][key]}), 5)
        with self.assertRaisesRegex(ValueError, 'explicit reference'):
            uploads.cover(rows, {'a', 'missing'}, False)
        self.assertEqual(uploads.cover(rows, set(), False), [])

    def test_listed_only_and_duplicate_waveforms(self):
        rows = [row(str(i), str(i % 5), {'a': 1}) for i in range(9)]
        rows[0]['lock'] = rows[1]['lock']
        chosen = uploads.cover(rows, {'a'}, True)
        self.assertEqual(len(chosen), 3)
        self.assertEqual(len({r['artist'] for r in chosen}), 3)
        self.assertEqual(len({r['lock']['sha256'] for r in chosen}), 3)
        with self.assertRaisesRegex(ValueError, 'explicit reference'):
            uploads.cover(rows, {'a'}, False)

    def test_chunking_by_count_and_duration(self):
        for duration, lengths in [(1, [45, 5]), (30, [23, 23, 4])]:
            rows = [row(str(i), 'user', {'a': 1}, duration) for i in range(50)]
            self.assertEqual([len(b) for b in uploads.chunks(rows)], lengths)
        with self.assertRaisesRegex(ValueError, 'duration'):
            list(uploads.chunks([row('x', 'user', {}, 31)]))

    def test_check_original_instead_of_padded_playback(self):
        raw = anonymous(b'\0\1' * 320, 16000)
        source = dict(lock=dict(rate=16000, sha256=digest(raw), playback='other'))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'one.wav'
            path.write_bytes(raw)
            self.assertEqual(uploads.checked_audio(path, source), digest(raw))
            path.write_bytes(anonymous(b'\0\1' * 4000, 16000))
            with self.assertRaisesRegex(ValueError, 'Different original'):
                uploads.checked_audio(path, source)

    def test_prepare_hides_ids_and_preserves_unknowns(self):
        def freeze(cmd, check):
            self.assertTrue(check)
            source = load(cmd[-2])
            clip = source['clips'][0]
            self.assertEqual(clip['truth'], {'a': 1, 'b': None})
            self.assertEqual(clip['provenance']['reference'], 'eval test:track')
            self.assertNotIn('track', clip['id'])
            self.assertNotIn('person', clip['group'])
            directory = Path(cmd[-1])
            (directory / 'audio').mkdir(parents=True)
            (directory / 'audio/c000000.wav').write_bytes(raw)
            (directory / 'manifest.json').write_text(
                '{"clips":[{"file":"c000000.wav","sha256":"' + digest(raw) + '"}]}')
            (directory / 'manifest.sha256').write_text('a' * 64)
        with tempfile.TemporaryDirectory() as tmp, patch('subprocess.run', side_effect=freeze):
            root = Path(tmp)
            (root / 'audio').mkdir()
            raw = anonymous(b'\0\1' * 16000, 16000)
            (root / 'audio/track.wav').write_bytes(raw)
            r = row('track', 'person', {'a': 1})
            r['lock'].update(rate=16000, sha256=digest(raw))
            plan = dict(labels=['a', 'b'], panels=[dict(name='p01', dataset='eval', rows=[r])])
            uploads.prepare(root, plan)
            result = load(root / 'catalog-uploads/plan.json')
            self.assertEqual(result['panels'], [dict(name='p01', dataset='eval', manifestSha256='a' * 64)])
            with self.assertRaisesRegex(ValueError, 'fresh output'):
                uploads.prepare(root, plan)
