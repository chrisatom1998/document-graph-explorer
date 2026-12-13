"""Check the optional paired listening control without local clips or API calls."""
import io
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

from astra_browser import evaluate, playback


class BrowserListeningTests(unittest.TestCase):
    def test_only_stereo_is_mixed_down(self):
        for channels, rate in [(1, 16000), (1, 44100), (2, 44100)]:
            blob = io.BytesIO()
            samples = np.array([-32000, 32000, 31000, 32000], dtype='<i2')
            with wave.open(blob, 'wb') as src:
                src.setparams((channels, 2, rate, len(samples) // channels, 'NONE', 'not compressed'))
                src.writeframes(samples.tobytes())
            with wave.open(io.BytesIO(playback(blob.getvalue()))) as dst:
                self.assertEqual(dst.getparams()[:4], (1, 2, rate, len(samples) // channels))
                pcm = np.frombuffer(dst.readframes(dst.getnframes()), '<i2')
                np.testing.assert_array_equal(pcm, samples if channels == 1 else [0, 31500])

    def test_reject_changed_control_before_reading_audio(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            (root / 'browser-controls-set').mkdir()
            (root / 'browser-controls-set/manifest.json').write_text('{"clips": []}')
            with self.assertRaisesRegex(ValueError, 'frozen browser control'):
                evaluate(root, True, root / 'reports')
            self.assertFalse((root / 'astra-browser').exists())


if __name__ == '__main__':
    unittest.main()
