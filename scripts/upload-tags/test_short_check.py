"""Offline integrity checks for the additional short field recordings."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import wave

import short_check as study


def wav(path, frames, channels=1, rate=study.RATE):
    with wave.open(str(path), 'wb') as out:
        out.setparams((channels, 2, rate, 0, 'NONE', 'not compressed'))
        out.writeframes(b'\x01\0' * channels * frames)
    return dict(sourceBytes=path.stat().st_size, sourceSha256=study.sha(path.read_bytes()))


class TestShortCheck(unittest.TestCase):
    def test_history_and_renamed_creators(self):
        def excluded(key='1', name='New', alias='Earlier', title='Test'):
            return study.exclude(key, name, alias, title, {'3'}, {'prior'}, {'other title'},
                                 lambda key, username: username == 'Reserved')

        self.assertIsNone(excluded())
        self.assertIsNone(excluded(alias=None))
        self.assertEqual(excluded(key='3'), 'prior clip')
        self.assertEqual(excluded(name=' PRIOR '), 'prior uploader')
        self.assertEqual(excluded(alias='Prior'), 'prior or reserved alias')
        self.assertEqual(excluded(alias='Reserved'), 'prior or reserved alias')
        self.assertEqual(excluded(title='OTHER\tTitle'), 'empty or repeated title')
        self.assertEqual(excluded(title=''), 'empty or repeated title')

    def test_no_missing_extra_or_changed_waveforms(self):
        data = {'42': [123, 'abc']}
        entry = {'path': 'clips/dev/42.wav', 'size': 123, 'lfs': {'oid': 'abc'}}
        with TemporaryDirectory() as d, patch.object(study, 'FILES', study.digest(data)), \
                patch('subprocess.check_output') as command:
            path = Path(d) / 'files.json'
            for rows in ([], [entry, entry], [dict(entry, path='clips/eval/42.wav')], [dict(entry, size=456)]):
                command.return_value = json.dumps(rows).encode()
                with self.assertRaises(ValueError):
                    study.file_info(path, ['42'], True)
                self.assertFalse(path.exists())
            command.return_value = json.dumps([entry]).encode()
            self.assertEqual(study.file_info(path, ['42'], True), data)
            command.reset_mock()
            self.assertEqual(study.file_info(path, ['42'], False), data)
            command.assert_not_called()
            with self.assertRaises(ValueError):
                study.file_info(path, ['42', '43'], False)

    def test_whole_file_timing_and_integrity(self):
        with TemporaryDirectory() as d:
            path = Path(d) / 'sample.wav'
            row = wav(path, study.MAX_FRAMES)
            self.assertEqual(len(study.decode(path, row)) / (2 * study.RATE), 2.25)
            with self.assertRaisesRegex(ValueError, 'Different source'):
                study.decode(path, dict(row, sourceSha256='wrong'))
            for wrong in (dict(frames=study.MAX_FRAMES + 1), dict(frames=0),
                          dict(frames=1000, channels=2), dict(frames=1000, rate=48000)):
                with self.assertRaisesRegex(ValueError, 'Unexpected WAV'):
                    study.decode(path, wav(path, **wrong))

    def test_duplicate_content_never_scored_twice(self):
        with TemporaryDirectory() as d, patch.dict(sys.modules, {'soundfile': object()}):
            root = Path(d)
            (root / 'source').mkdir()
            (root / 'audio').mkdir()
            row = dict(id='fsd50k-dev:42', **wav(root / 'source/42.wav', 20))
            pcm = study.sha(study.decode(root / 'source/42.wav', row))
            dropped = {}
            self.assertEqual(study.collect(root, [row], dropped, {pcm}, False), [])
            self.assertEqual(dropped, {'42': 'prior PCM'})
            second = dict(id='fsd50k-dev:43', **wav(root / 'source/43.wav', 20))
            (root / 'audio/42.flac').write_bytes(b'cached conversion')
            dropped = {}
            with patch.object(study, 'verify_audio') as verify:
                self.assertEqual(len(study.collect(root, [row, second], dropped, set(), False)), 1)
                verify.assert_called_once()
            self.assertEqual(dropped, {'43': 'repeated PCM'})

    def test_count_mapped_absences_and_distinct_creators(self):
        first = dict(artist='A', licence='CC0', labels={'cat:voice': 0, 'cat:knock': 0})
        second = dict(first, labels={'cat:voice': 1, 'cat:knock': 1})
        summary = study.summary([first, second])
        self.assertEqual(summary['uploaders'], 1)
        self.assertEqual(summary['clips'], 2)
        self.assertEqual(summary['negativesOnly'], 1)
        self.assertEqual(summary['positiveTags'], 2)
        self.assertEqual(summary['primaryPositiveTags'], 1)


if __name__ == '__main__':
    unittest.main()
