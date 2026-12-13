"""Check the optional paired listening control without local clips or API calls."""
import io
import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np

from astra import AGENT_SHA256, answer_bytes, digest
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

    def test_supplement_checks_all_blind_answers_before_scoring(self):
        with tempfile.TemporaryDirectory() as name:
            work = Path(name)
            folder = work / 'browser-controls-set'
            (folder / 'audio').mkdir(parents=True)
            (work / 'audio').mkdir()
            wav = io.BytesIO()
            with wave.open(wav, 'wb') as out:
                out.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
                out.writeframes(b'AB' * 1600)
            data = wav.getvalue()
            (folder / 'audio/note.wav').write_bytes(data)
            clips, hits = [], {}
            for i in range(54):
                uid = f'toy:{i}'
                if i < 36:
                    hits[uid] = []
                    (work / f'audio/{i}.wav').write_bytes(data)
                clips.append(dict(id=str(i), seconds=.1, file='note.wav', sha256=digest(data), group='g',
                                  truth={'effect:kick': 0}, provenance=dict(reference=digest(uid.encode()))))
            manifest = json.dumps(dict(labels=['effect:kick'], clips=clips), separators=(',', ':'), sort_keys=True)
            (folder / 'manifest.json').write_text(manifest)
            lock = dict(clips={uid: dict(uid=uid) for uid in hits})
            output = work / 'reports'
            with (patch('astra_browser.MANIFEST', digest(manifest.encode())), patch('astra_browser.require_public'),
                  patch('astra_browser.check_lock', return_value=lock), patch('astra_browser.collect', return_value=hits)):
                evaluate(work, True, output)
                extra = {}
                for part in range(1, 4):
                    for i in range(6):
                        path = work / f'astra-browser/blind-{part:02d}/batch-{i}.json'
                        code = f'A{part:02d}{i+1:02d}'
                        path.write_text(json.dumps({code: []}))
                        extra[code] = []
                expected = digest(answer_bytes(extra))
                with patch.dict(AGENT_SHA256, {'astra-browser': expected}):
                    evaluate(work, False, output)
                    result = json.loads((output / 'astra-browser-controls.json').read_text())
                    self.assertEqual(result['supplementalAnswersSha256'], expected)
                    path.write_text(json.dumps({code: ['kick']}))
                    with patch('astra_browser.count') as score, self.assertRaisesRegex(ValueError, 'sealed agent'):
                        evaluate(work, False, output)
                    score.assert_not_called()


if __name__ == '__main__':
    unittest.main()
