"""Anonymous listening must be complete and use the local tag definitions."""
import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from astra import (HITS, LABELS, MODEL, REPO, REVISION, check_lock, checked_answer, collect, digest, prepare,
                   request_body, run_api, verified_batches)
from compare_astra import MERGES, browser_subset, count, duration, local_labels, truth, verdict, verify_local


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

    def test_source_aliases_share_one_display_decision(self):
        keys = {'effect:cymbal': 'cymbal', 'effect:tambourine': 'tambourine'}
        raw = {self.uid: ['source:cymbal', 'source:cymbals', 'source:tambourine', 'effect:tambourine']}
        self.assertEqual(local_labels(raw, keys), {self.uid: {'cymbal', 'tambourine'}})

    def test_browser_sample_matches_frozen_manifest(self):
        path = self.work / 'browser-set/manifest.json'
        path.parent.mkdir()
        clip = dict(split='test', sha256=digest(self.wav.read_bytes()), seconds=.5, truth={'source:breath': 0},
                    provenance=dict(reference='public ' + self.uid))
        args = (self.work, [self.item], {self.uid: .5}, {self.uid: []}, {'source:breath': 'breath'})
        path.write_text(json.dumps(dict(clips=[clip]), sort_keys=True, separators=(',', ':')))
        sealed = digest(path.read_bytes())
        path.with_suffix('.sha256').write_text(sealed)
        self.assertEqual(browser_subset(*args)['manifest'], sealed)
        path.write_text(json.dumps(dict(clips=[clip, clip]), sort_keys=True, separators=(',', ':')))
        with self.assertRaisesRegex(ValueError, 'digest'):
            browser_subset(*args)
        path.with_suffix('.sha256').write_text(digest(path.read_bytes()))
        with self.assertRaisesRegex(ValueError, 'Duplicate recording'):
            browser_subset(*args)

    def test_decision_separates_a_gain_from_its_uncertainty(self):
        before = dict(f1=.75, macroF1=.6)
        scores = dict(all=dict(before=before, after=before))
        self.assertFalse(verdict(scores, None)['higherMicroF1'])
        scores['all']['after'] = dict(f1=.77, macroF1=.55)
        result = verdict(scores, dict(difference95={'f1': [-.005, .04]}))
        self.assertTrue(result['higherMicroF1'])
        self.assertLess(result['macroF1Change'], 0)
        self.assertFalse(result['lower95AboveZero'])

    def test_short_controls_preserve_samples_and_allow_only_trailing_silence(self):
        for prefix, name, suffix, frames in [('drums', 'drum-hit', 'a' * 64, 700), ('nsynth', 'test-hit', 'bass', 1600)]:
            uid = name + '-' + suffix
            folder = self.work / name
            folder.mkdir()
            (folder / (name + '.json')).write_text(json.dumps(dict(items=[dict(id=prefix + ':' + uid)])))
            with wave.open(str(self.work / 'audio' / (uid + '.wav')), 'wb') as f:
                f.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
                f.writeframes(b'AB' * frames)
        with patch('builtins.print'):
            prepare(self.work, HITS)
        lock = check_lock(self.work, HITS)
        folder, _, batch = next(verified_batches(self.work, lock, HITS))
        for code, blob in batch.items():
            frames = round(lock['clips'][code]['seconds'] * 16000)
            self.assertEqual(blob[44:], b'AB' * frames + bytes((4000-frames) * 2 if frames < 1600 else 0))
        with patch('astra.urlopen') as client, self.assertRaises(ValueError):
            run_api(self.work, lock, HITS)
        client.assert_not_called()
        (folder / 'playback' / 'A0001.wav').write_bytes(b'wrong data')
        with self.assertRaisesRegex(ValueError, 'playback'):
            next(verified_batches(self.work, lock, HITS))

    def test_sparseness_is_preserved_for_one_shot_controls(self):
        keys = {'effect:clap': 'clap', 'effect:snare': 'snare', 'effect:kick': 'kick'}
        item = dict(self.item, labels={'cat:clap': 1, 'cat:kick': 0})
        shown = {self.uid: ['clap', 'snare', 'kick', 'percussion']}
        result = count([item], {self.uid: .5}, shown, keys, sparse=True)
        self.assertEqual(result['groupCounts'], [dict(tp=1, fp=1, fn=0, negatives=1)])


if __name__ == '__main__':
    unittest.main()
