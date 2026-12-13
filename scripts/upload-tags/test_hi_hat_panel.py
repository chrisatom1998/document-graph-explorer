"""Contracts for the independent drum kits. Use no private audio or network."""
from importlib.util import find_spec
import io
import json
from pathlib import Path
import tempfile
import unittest

from catalog_listen import SEPARATE, SETS
from hi_hat_panel import LIMIT, RATE, banks, git_blob, pcm, references, sources


class Hats(unittest.TestCase):
    def test_selection_is_pinned_and_separate(self):
        data = banks()
        self.assertTrue(SEPARATE.keys().isdisjoint(SETS))
        self.assertEqual(SEPARATE['hats-test'], ('hats', 'test'))
        for kind, positive, count, groups in [('acoustic', 144, 432, 3), ('electronic', 25, 96, 6)]:
            rows = [b for b in data if b['kind'] == kind]
            self.assertEqual(len({r['group'] for r in rows}), groups)
            self.assertEqual(sum(len(b['hits']['hi-hat']) for b in rows), positive)
            self.assertEqual(sum(len(v) for b in rows for v in b['hits'].values()), count)
            for bank in rows:
                self.assertIn(bank['revision'], bank['licenseSourceUrl'])
                self.assertTrue(bank['creator'])
                if kind == 'acoustic':
                    self.assertEqual(len(bank['hits']['hi-hat']), 24)
                    self.assertEqual(sum(len(v) for k, v in bank['hits'].items() if k.endswith(' cymbal')), 24)

    def test_hi_hat_is_distinct_from_ride_and_crash(self):
        for label in ['crash cymbal', 'splash cymbal', 'ride cymbal', 'cymbal']:
            self.assertEqual(references(label)['cat:hi-hat'], 0)
            self.assertEqual(references(label)['cat:cymbal'], 1)
        self.assertEqual(references('hi-hat')['cat:cymbal'], 0)
        for label in ['rimshot', 'clap']:
            self.assertNotIn('cat:snare', references(label))
        with self.assertRaisesRegex(ValueError, 'cymbal'):
            references('unmapped cymbal')

    def test_offline_sources_pin_take_and_hash(self):
        bank = dict(repo='example/panel', revision='release', kit='demo', hits={'hi-hat': [git_blob(b'abc')]})
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            cache = folder / 'cache'
            cache.mkdir()
            sha = git_blob(b'abc')
            entry = dict(path='A B/hit.wav', sha=sha, type='blob', size=3)
            (cache / sha).write_bytes(b'abc')
            tree = cache / 'demo.tree'
            tree.write_text(json.dumps(dict(sha='release', truncated=False, tree=[entry])))
            [(drum, key, url, data)] = sources(folder, bank, False)
            self.assertEqual((drum, key, data), ('hi-hat', sha, b'abc'))
            self.assertTrue(url.endswith('A%20B/hit.wav'))
            (cache / sha).write_bytes(b'bad')
            with self.assertRaisesRegex(ValueError, 'Git blob'):
                list(sources(folder, bank, False))
            tree.write_text(json.dumps(dict(sha='release', truncated=False, tree=[entry, entry])))
            with self.assertRaisesRegex(ValueError, 'one source'):
                list(sources(folder, bank, False))

    @unittest.skipUnless(all(find_spec(p) for p in ('numpy', 'scipy', 'soundfile')), 'Optional audio dependencies')
    def test_cropping_resampling_and_fade(self):
        import numpy as np
        import soundfile as sf

        def convert(samples, rate=RATE):
            buffer = io.BytesIO()
            sf.write(buffer, samples, rate, format='WAV', subtype='FLOAT')
            return pcm(buffer.getvalue())

        exact, cropped = convert(np.full((LIMIT, 2), [.1, .3]))
        self.assertFalse(cropped)
        self.assertEqual(exact[-1], round(.2 * 32767))
        hit, cropped = convert(np.full(192000 * 3, .4), 192000)
        self.assertTrue(cropped)
        self.assertEqual(len(hit), LIMIT)
        self.assertEqual(hit[-1], 0)
        self.assertGreater(hit[-RATE // 100], 0)
        with self.assertRaisesRegex(ValueError, 'Silent'):
            convert(np.zeros(2304))
