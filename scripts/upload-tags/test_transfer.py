"""Offline tests for the fresh-uploader FSD50K transfer sample."""
import csv
import json
import shutil
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import transfer as tr


def wav(path, value=1):
    with wave.open(str(path), 'wb') as out:
        out.setparams((1, 2, 44100, 4410, 'NONE', 'not compressed'))
        out.writeframes(bytes([value, 1, 255, 242]) * 2205)


class TransferTests(unittest.TestCase):
    def test_all_eligible_clips_with_normalized_exclusions_and_label_overrides(self):
        names = ['first', ' Straße ', 'reserved', ' ', *['other'] * 4, 'clean']
        info = {str(i): {'uploader': name} for i, name in enumerate(names)}
        rows = [dict(fname=k, labels='Snare_drum' if k != '8' else 'Unknown') for k in info]

        def choose(sequence):
            return tr.select(sequence, info, {'0'}, {'strasse'}, lambda k, u: u == 'reserved')

        tags, clips, items = choose(rows)
        self.assertEqual((tags, clips, items), choose(rows[::-1]))
        self.assertEqual([c['fname'] for c in clips], list('45678'))
        self.assertEqual(items[0]['labels']['cat:drums'], 'present')
        self.assertEqual(items[-1]['labels']['cat:drums'], 'absent')
        self.assertTrue(all(i['id'].startswith('fsd50k-eval:') for i in items))

    def test_metadata_change_prevents_download(self):
        with tempfile.TemporaryDirectory() as path, patch.object(tr, 'fetch') as fetch:
            work = Path(path)
            (work / 'meta').mkdir()
            (work / 'meta/eval.csv').write_text('changed')
            with self.assertRaisesRegex(ValueError, 'metadata digest'):
                tr.main(work, True)
            fetch.assert_not_called()

    def test_legacy_ids_are_checked_without_persisting_audio(self):
        with tempfile.TemporaryDirectory() as path:
            work = Path(path)
            (work / 'transfer').mkdir()
            (work / 'audio').mkdir()
            first = work / 'audio/1.wav'
            wav(first)
            before = tr.sha(first)

            def fetch(remote, local):
                self.assertEqual(remote, 'clips/eval/2.wav')
                wav(local, 2)

            with patch.object(tr, 'fetch', side_effect=fetch) as get:
                prior = tr.previous_pcm(work, {'1': 'dev', '2': 'eval'})
                self.assertEqual(prior, tr.previous_pcm(work, {'1': 'dev', '2': 'eval'}))
                get.assert_called_once()
            self.assertEqual(tr.sha(first), before)
            self.assertEqual(set(work.rglob('*.wav')), {first})
            self.assertEqual(len(set(prior.values())), 2)

    def test_prior_and_internal_pcm_duplicates_are_excluded_before_export(self):
        info = {k: dict(uploader=k, title='hidden', license='local') for k in '123'}
        rows = [dict(fname=k, labels='Door') for k in info]
        tags, clips, items = tr.select(rows, info, set(), set(), lambda *_: False)
        previous = {'old': 'a'}
        audio = {k: dict(pcmSha256=v, fileSha256='f', bytes=5, seconds=.25) for k, v in zip('123', 'abb')}
        with self.assertRaisesRegex(ValueError, 'Incomplete'):
            tr.filter_audio(clips, items, previous, {})
        with self.assertRaisesRegex(ValueError, 'Mismatched'):
            tr.filter_audio(clips, items[::-1], previous, audio)
        with tempfile.TemporaryDirectory() as path:
            work = Path(path)
            out = work / 'transfer'
            out.mkdir()
            tr.export(work, dict(tags=tags), info, clips, items, previous, audio)
            provenance = json.loads((out / 'provenance.json').read_text())
            self.assertEqual(provenance['dropped'], {'1': 'prior', '3': 'repeated'})
            self.assertEqual(provenance['clips'], 1)
            self.assertNotIn('hidden', (out / 'items.json').read_text())
            self.assertEqual(json.loads((out / 'transfer.json').read_text())['items'][0]['name'], 'hidden')
            with (out / 'manifest.csv').open() as f:
                self.assertEqual(next(csv.DictReader(f))['id'], 'fsd50k-eval:2')

    @unittest.skipUnless(shutil.which('ffmpeg'), 'requires FFmpeg')
    def test_lossless_reuse_and_native_resampling(self):
        with tempfile.TemporaryDirectory() as path, patch.object(tr, 'fetch') as get:
            work = Path(path)
            (work / 'transfer').mkdir()
            (work / 'audio').mkdir()
            source, encoded = work / 'audio/1.wav', work / 'audio/1.flac'
            wav(source)
            clips = [{'fname': '1'}]
            records = tr.download(work, clips)
            self.assertEqual(records['1']['pcmSha256'], tr.inspect_wav(source)[1])
            self.assertEqual(tr.download(work, clips), records)
            get.assert_not_called()
            for rate in ('32000', '48000'):
                def native(file):
                    return subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(file),
                                                    '-ac', '1', '-ar', rate, '-f', 'f32le', 'pipe:1'])
                self.assertEqual(native(source), native(encoded))
            encoded.write_bytes(b'corrupt')
            with self.assertRaisesRegex(ValueError, 'Cached transfer'):
                tr.download(work, clips)


if __name__ == '__main__':
    unittest.main()
