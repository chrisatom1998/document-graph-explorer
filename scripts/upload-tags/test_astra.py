"""Anonymous listening must be complete and use the local tag definitions."""
import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from astra import (AGENT_SHA256, ENDINGS, HITS, LABELS, MIXED, MODEL, REPO, REVISION, TRANSFER, check_lock, checked_answer, collect,
                   digest, listening_audio, prepare, request_body, run_api, verified_batches)
from compare_astra import (MERGES, annotation_identity, browser_subset, count, duration, evaluate, keep_short_local, local_labels,
                           read_decisions, targets, truth, verdict, verify_local)


def annotations():
    names = set(LABELS).union(*MERGES.values())
    return {'cat:' + key: 'absent' for key in names}


class TestBlind(unittest.TestCase):
    def test_ending_controls_use_the_same_prompt_and_only_annotated_pairs(self):
        self.assertEqual(ENDINGS.prompt, MIXED.prompt)
        keys = {'source:' + tag: tag for tag in ('strings', 'voice', 'guitar')}
        item = dict(labels={'cat:voice': 'absent', 'cat:guitar': 'present'})
        self.assertEqual(targets(item, keys, sparse=True), {'source:voice': 0, 'source:guitar': 1})
        with self.assertRaises(ValueError):
            targets(dict(labels={'cat:voice': 'unknown'}), keys, sparse=True)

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

    def test_lossless_transfer_uses_the_same_samples_and_strips_metadata(self):
        root = self.work / 'transfer'
        (root / 'records').mkdir(parents=True)
        (root / 'transfer.json').write_bytes((self.work / 'eval/eval.json').read_bytes())
        compressed = self.work / 'audio' / '12345.flac'
        compressed.write_bytes(b'lossless')
        pcm = b'\x80\x7f' * 22050
        record = dict(fileSha256=digest(compressed.read_bytes()), pcmSha256=digest(pcm), seconds=.5)
        (root / 'records/12345.json').write_text(json.dumps(record))
        with patch('astra.transfer_pcm', return_value=pcm), patch('builtins.print'):
            prepare(self.work, TRANSFER)
            lock = check_lock(self.work, TRANSFER)
            [(folder, _, batch)] = verified_batches(self.work, lock, TRANSFER)
            self.assertEqual(folder.parent.name, 'astra-transfer')
            self.assertEqual(batch['A0001'], (self.folder / 'A0001.wav').read_bytes())
        with patch('astra.transfer_pcm', return_value=bytes(len(pcm))):
            with self.assertRaisesRegex(ValueError, 'PCM'):
                listening_audio(self.work, self.uid, TRANSFER)
        compressed.write_bytes(b'wrong file')
        with self.assertRaisesRegex(ValueError, 'Changed transfer'):
            listening_audio(self.work, self.uid, TRANSFER)

    def test_duration_option_uses_only_complete_ten_to_thirty_second_answers(self):
        seconds = dict(enumerate((2.25, 9.999, 10, 30, 30.001)))
        local, answer = dict.fromkeys(seconds, 'local'), dict.fromkeys(seconds, 'astra')
        self.assertEqual(list(keep_short_local(local, answer, seconds).values()),
                         ['local', 'local', 'astra', 'astra', 'local'])
        with self.assertRaisesRegex(ValueError, 'Unpaired'):
            keep_short_local(local, {}, seconds)

    def test_coverage_and_pcm(self):
        with self.assertRaisesRegex(ValueError, 'Missing predictions'):
            collect(self.work, self.lock, 'agents')
        (self.folder / 'batch-0.json').write_text('{"A0001":[]}')
        with patch.dict(AGENT_SHA256, astra=digest(b'{"fsd50k-eval:12345": []}\n')):
            self.assertEqual(collect(self.work, self.lock, 'agents'), {self.uid: []})
        (self.folder / 'A0001.wav').write_bytes(b'corrupt')
        with self.assertRaisesRegex(ValueError, 'Mismatched recording'):
            collect(self.work, self.lock, 'agents')

    def test_rejects_valid_but_changed_agent_batch_and_keeps_api_independent(self):
        original = b'{"fsd50k-eval:12345": ["bell", "snare"]}\n'
        (self.folder.parent / 'agents-predictions.json').write_bytes(original)
        batch = self.folder / 'batch-0.json'
        batch.write_text('{"A0001":["snare","bell"]}')
        with patch.dict(AGENT_SHA256, astra=digest(original)):
            self.assertEqual(collect(self.work, self.lock, 'agents'), {self.uid: ['bell', 'snare']})
            batch.write_text('{"A0001":["snare"]}')
            with self.assertRaisesRegex(ValueError, 'sealed agent'):
                collect(self.work, self.lock, 'agents')
            (self.folder / 'api-0.json').write_bytes(batch.read_bytes())
            self.assertEqual(collect(self.work, self.lock, 'api'), {self.uid: ['snare']})

    def test_invalid_local_decisions(self):
        for raw in [b'{"id":[],"id":[]}', b'{"id":"kick"}', b'{"id":[3]}', b'[]']:
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                read_decisions(raw)

    def test_refuses_swapped_reference_labels_despite_identical_local_totals(self):
        other = dict(self.item, id='fsd50k-eval:67890', labels=annotations())
        self.item['labels']['cat:bell'] = 1
        items = [self.item, other]
        seconds = {i['id']: .5 for i in items}
        keys = {'source:' + t: t for t in LABELS}
        decisions = dict.fromkeys(seconds, [])
        report = dict(count(items, seconds, decisions, keys), annotationIdentity=annotation_identity(items, keys),
                      clips=2, inputIdentity='same')
        self.item['labels'], other['labels'] = other['labels'], self.item['labels']
        verify_local(count(items, seconds, decisions, keys), report)
        (self.work / 'eval/eval.json').write_text(json.dumps(dict(items=items)))
        lock = dict(prompt='fixed', batchSize=2, clips={k: dict(uid=k, seconds=v) for k, v in seconds.items()}, parts=[[]])
        with (patch('compare_astra.check_lock', return_value=lock), patch('compare_astra.require_public'),
              patch('compare_astra.input_identity', return_value='same'), patch('compare_astra.load', return_value=report),
              patch('compare_astra.collect', return_value={self.uid: ['bell'], other['id']: []})):
            with self.assertRaisesRegex(ValueError, 'Different reference'):
                evaluate(self.work, self.work / 'results', ['local'], 'agents')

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
        known = [['effect:clap', 1], ['effect:kick', 0]]
        raw = json.dumps([[self.uid, item['artist'], known, None]], separators=(',', ':')).encode()
        self.assertEqual(annotation_identity([item], keys, sparse=True), digest(raw))
        item['labels']['cat:snare'] = 0
        self.assertNotEqual(annotation_identity([item], keys, sparse=True), digest(raw))


if __name__ == '__main__':
    unittest.main()
