"""Anonymous listening must be complete and use the local tag definitions."""
import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from astra import (LABELS, MODEL, REPO, REVISION, check_lock, checked_answer, collect, prepare, request_body, run_api)
from compare_astra import MERGES, count, duration, local_labels, truth, verify_local


def annotations():
    names = set(LABELS).union(*MERGES.values())
    return {'cat:' + key: 'absent' for key in names}


class TestBlind(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        (self.work / 'audio').mkdir()
        (self.work / 'eval').mkdir()
        self.wav = self.work / 'audio/12345.wav'
        with wave.open(str(self.wav), 'wb') as data:
            data.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
            data.writeframes(b'\x80\x7f' * 22050)
        self.uid = 'fsd50k-eval:12345'
        self.item = dict(id=self.uid, artist='private-uploader', name='leaky-title.wav', labels=annotations())
        meta = dict(source='https://huggingface.co/datasets/' + REPO, revision=REVISION, items=[self.item])
        (self.work / 'eval/eval.json').write_text(json.dumps(meta))
        with patch('builtins.print'), patch('astra.urlopen') as client:
            prepare(self.work)
            client.assert_not_called()
        self.lock = check_lock(self.work)
        self.folder = self.work / 'astra/blind-01'

    def test_request_contains_only_anonymous_code_prompt_vocabulary_and_audio(self):
        params = request_body({'A0001': (self.folder / 'A0001.wav').read_bytes()})
        self.assertEqual(params['model'], MODEL)
        self.assertFalse(params['store'])
        self.assertEqual(params['input'][0]['content'][1]['text'], 'A0001')
        self.assertTrue(params['input'][0]['content'][2]['audio_url'].startswith('data:audio/wav;base64,'))
        for field in ('name', 'id', 'artist'):
            self.assertNotIn(self.item[field], json.dumps(params))

    def test_coverage_and_pcm(self):
        with self.assertRaisesRegex(ValueError, 'Missing predictions'):
            collect(self.work, self.lock, 'agents')
        (self.folder / 'batch-0.json').write_text('{"A0001":[]}')
        self.assertEqual(collect(self.work, self.lock, 'agents'), {self.uid: []})
        (self.folder / 'A0001.wav').write_bytes(b'corrupt')
        with self.assertRaisesRegex(ValueError, 'Mismatched recording'):
            collect(self.work, self.lock, 'agents')

    def test_rejects_bad_batches(self):
        for answer in ['{}', '{"A":[],"B":[]}', '{"A":[],"A":[]}', '{"A":["unknown"]}', '{"A":["snare","snare"]}']:
            with self.subTest(answer=answer), self.assertRaises(ValueError):
                checked_answer(answer, ['A'])

    def test_no_upload_of_arbitrary_corpus_or_name(self):
        with self.assertRaisesRegex(ValueError, 'Anonymous batch'):
            request_body({'leaky-title.wav': b'raw'})
        with patch('astra.urlopen') as client, self.assertRaisesRegex(ValueError, 'pinned public'):
            run_api(self.work, self.lock)
        client.assert_not_called()

    def test_same_tag_counts_and_aliases(self):
        self.item['labels'].update({'cat:vocal breath': 'present', 'cat:vocal gasp': 'present', 'cat:cymbal': 1})
        self.assertEqual(truth(self.item), {'breath', 'cymbal'})
        keys = {'source:breath': 'breath', 'effect:cymbal': 'cymbal'}
        shown = local_labels({self.uid: ['source:cymbals', 'source:breath']}, keys)
        local = count([self.item], {self.uid: 2.25}, shown, keys)
        self.assertEqual(local['groupCounts'][0], dict(tp=2, fp=0, fn=0, negatives=0))
        self.assertEqual(local['current']['source:breath']['oneShots']['tp'], 1)
        wrong = count([self.item], {self.uid: 2.251}, shown, keys)
        with self.assertRaisesRegex(ValueError, 'do not reproduce'):
            verify_local(wrong, local)
        self.assertEqual([duration(x) for x in [2.25, 2.251, 10, 30]], ['oneShots', 'shortSamples', 'medium', 'medium'])


if __name__ == '__main__':
    unittest.main()
