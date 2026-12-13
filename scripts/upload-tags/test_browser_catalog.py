"""Verify the identity checks at the browser and listening-study boundary."""
import tempfile
import unittest
import wave
from pathlib import Path

from browser_catalog import BASE, group, match_inputs, native
from astra import digest


class TestBrowserCatalog(unittest.TestCase):
    def test_untested_aliases_and_stale_graphs(self):
        classifiers = {k: BASE[k] for k in ('learned', 'shortClip')}
        metadata = dict(taggerPolicySha256=BASE['policy'], graphSha256='old', classifiers=classifiers)
        pair = dict(metadata, manifest='set', build='version', clips=1)
        bundle = dict(origin=dict(metadata, manifestSha256='set', buildSha256='version'),
                      labels={'one': {'tags': ['source:cymbal', 'effect:cymbal', 'source:bass']}})
        aliases = {'source:cymbal': 'effect:cymbal'}
        keys = {'effect:cymbal', 'source:bass guitar'}
        self.assertEqual(native(bundle, pair, 'set', BASE, aliases, keys), {'one': {'effect:cymbal'}})
        with self.assertRaisesRegex(ValueError, 'browser evidence'):
            native(bundle, dict(pair, graphSha256='new'), 'set', BASE, aliases, keys)
        with self.assertRaisesRegex(ValueError, 'browser decisions'):
            native(bundle, dict(pair, clips=2), 'set', BASE, aliases, keys)

    def test_matching_waves_and_truth(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / 'audio').mkdir()
            path = folder / 'audio/example.wav'
            with wave.open(str(path), 'wb') as f:
                f.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
                f.writeframes(bytes(882))
            reference = dict(artist='creator', labels={'a': 1, 'b': 0})
            sha = digest(path.read_bytes())
            clip = dict(file=path.name, group=group(reference), truth={'a': 1}, sha256=sha,
                        provenance={'reference': 'source one'})
            data = [dict(labels={'one': dict(sha256=sha)})]
            args = folder, dict(clips=[clip]), {'one': reference}
            self.assertEqual(match_inputs(*args, {'one': sha}, data), [reference])
            with self.assertRaisesRegex(ValueError, 'audio'):
                match_inputs(*args, {'one': 'other'}, data)
            clip['truth']['a'] = 0
            with self.assertRaisesRegex(ValueError, 'annotations'):
                match_inputs(*args, {'one': sha}, data)


if __name__ == '__main__':
    unittest.main()
