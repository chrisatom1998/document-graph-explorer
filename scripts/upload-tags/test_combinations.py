"""Exact-match controls built from artificial recordings and display decisions."""
import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from astra import LABELS, MIXED, MODEL, REPO, REVISION
from combinations import POLICY, annotation_identity, evaluate, summarize
from compare import PARTS
from compare_astra import MERGES, count, input_identity

KEYS = {'source:' + t: t for t in LABELS}


def clip(n, *tags):
    names = set(LABELS).union(*MERGES.values())
    return dict(id=f'fsd50k-eval:{n}', artist='hidden-artist', name='hidden-title.wav',
                labels={'cat:' + t: int(t in tags) for t in names})


class TestCombinations(unittest.TestCase):
    def setUp(self):
        self.items = [clip(1), clip(2, 'guitar', 'acoustic guitar'), clip(3, 'kick', 'drums', 'percussion'),
                      clip(4, 'voice', 'piano'), clip(5, 'water ambience', 'environmental sound')]
        self.seconds = {i['id']: .5 for i in self.items}
        self.answers = dict(zip(self.seconds, [[], ['guitar'], ['drums'], ['voice', 'piano', 'bell'], []]))

    def score(self):
        return summarize(self.items, self.seconds, KEYS, self.answers)

    def test_partial_extra_exact_and_hierarchical(self):
        parts = self.score()
        self.assertEqual(parts['none']['exact'], 1)
        self.assertIsNone(parts['none']['recoveredAllRate'])
        self.assertEqual(parts['single']['exact'], 1)  # two guitar names collapse
        many = parts['multiple']
        self.assertEqual((many['clips'], many['atLeastOne'], many['recoveredAll'], many['exact']), (3, 2, 1, 0))
        self.assertEqual(many['withExtraTagsRate'], 1 / 3)
        self.assertEqual(many['labels']['precision'], 3 / 4)
        self.assertEqual(many['labels']['recall'], 3 / 7)
        self.assertEqual(many['labels']['f1'], 6 / 11)
        self.assertEqual(parts['multipleFamilies']['clips'], 1)
        self.assertEqual(parts['multipleFamilies']['recoveredAllRate'], 1)
        self.assertEqual(parts['multipleFamilies']['exactRate'], 0)
        self.assertEqual(parts['all']['exactRate'], 2 / 5)
        self.assertEqual(parts['all']['recoveredAllRate'], 2 / 4)
        self.assertEqual(parts['all']['atLeastOneRate'], 3 / 4)

    def test_empty_subset_and_missing_prediction(self):
        row = self.items[0]
        parts = summarize([row], self.seconds, KEYS, {row['id']: ['voice', 'bell']})
        self.assertIsNone(parts['multiple']['exactRate'])
        self.assertEqual(parts['none']['withExtraTags'], 1)
        self.assertEqual(parts['none']['labels']['fp'], 2)
        self.answers.pop(row['id'])
        with self.assertRaisesRegex(ValueError, 'Missing'):
            self.score()

    def test_local_and_optional_astra_use_matched_display_decisions(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            folder = work / 'eval'
            folder.mkdir()
            (work / 'audio').mkdir()
            for i in range(1, len(self.items) + 1):
                with wave.open(str(work / f'audio/{i}.wav'), 'wb') as f:
                    f.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
                    f.writeframes(b'AB' * 22050)
            data = dict(source='https://huggingface.co/datasets/' + REPO, revision=REVISION, items=self.items)
            (folder / 'eval.json').write_text(json.dumps(data))
            counts = count(self.items, self.seconds, self.answers, KEYS)
            durations = {k: len(self.items) if k == 'oneShots' else 0 for k in PARTS[1:]}
            report = dict(counts, inputIdentity=input_identity(work, self.items),
                          annotationIdentity=annotation_identity(self.items, KEYS),
                          complete=True, clips=len(self.items), unscoredClips=[], durations=durations, mode='full',
                          set='eval-files', reliableOnly=False, withNames=False, policyFiles={}, clapAudio=['file'],
                          scope='local', clapBackend='test', models={})
            displayed = {uid: ['source:' + t for t in tags] + ['source:outside'] for uid, tags in self.answers.items()}
            for run in ('before', 'after'):
                (folder / f'{run}.json').write_text(json.dumps(report))
                (folder / f'{run}-labels.json').write_text(json.dumps(displayed))
            args = work, work / 'reports', ['before', 'after']
            with patch('combinations.collect') as collect:
                local = evaluate(*args)
                collect.assert_not_called()
            self.assertNotIn(MODEL, local['runs'])
            lock = dict(prompt='fixed', clips={k: dict(uid=k, seconds=v) for k, v in self.seconds.items()})
            with (patch('combinations.check_lock', return_value=lock), patch('combinations.require_public') as check,
                  patch('combinations.collect', return_value=self.answers)):
                paired = evaluate(*args, source='agents')
                check.assert_called_once_with(lock, MIXED)
            self.assertEqual(paired['runs'][MODEL]['parts'], local['runs']['before']['parts'])
            selection = work / 'selection.json'
            selection.write_text('{}')
            (folder / 'release.json').write_text(json.dumps({**report, 'policyFiles': POLICY}))
            (folder / 'release-labels.json').write_text(json.dumps(displayed))
            heard = {uid: ['voice', 'drums'] for uid in self.answers}
            with (patch('combinations.check_lock', return_value=lock), patch('combinations.require_public'),
                  patch('combinations.collect', return_value=heard), patch('combinations.load_selection', return_value=['drums'])):
                combined = evaluate(work, work / 'reports', ['release'], 'agents', selection=selection)
            parts = combined['runs']
            self.assertEqual(parts['keepUnder10Local']['parts'], parts['release']['parts'])
            self.assertEqual(parts['bySound']['parts']['none']['labels']['fp'], 1)
            self.assertEqual(parts[MODEL]['parts']['none']['labels']['fp'], 2)
            text = (work / 'reports/combinations.json').read_text()
            self.assertNotIn('hidden-', text)
            self.assertNotIn('fsd50k-eval:', text)
            displayed[self.items[0]['id']] = ['source:bell']
            (folder / 'after-labels.json').write_text(json.dumps(displayed))
            with self.assertRaisesRegex(ValueError, 'do not reproduce'):
                evaluate(*args)
            data['items'][0]['artist'] = 'changed'
            (folder / 'eval.json').write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, 'Different reference'):
                evaluate(*args)


if __name__ == '__main__':
    unittest.main()
