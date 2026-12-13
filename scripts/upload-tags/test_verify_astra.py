"""Exercise the release decision on toy exports from the real report writers."""
import csv
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from astra import AGENT_SHA256, BATCH_SIZE, LABELS, MIXED, answer_bytes, digest
from compare import PARTS
from compare_astra import annotation_identity, count, evaluate, input_identity
from report import compile_runs, write_csv
from test_astra import annotations
from verify_astra import BASE, MODELS, RUNS, SCOPE, verify_release


class TestPublishedComparison(unittest.TestCase):
    def test_blind_astra_against_all_three_frozen_models(self):
        evidence = Path(__file__).resolve().parents[2] / 'docs/evaluations/upload-accuracy-2026-12-13'
        result = verify_release(evidence / 'frozen')
        self.assertEqual(result['bestLocalRuns'], ['phase5'])
        self.assertTrue(result['replaceWithAstra'])


class TestRelease(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.output = self.work / 'tables'
        self.folder = self.work / 'eval'
        self.folder.mkdir()
        (self.work / 'audio').mkdir()
        self.items = []
        for i in range(20):
            labels = annotations()
            labels['cat:bell'] = 1
            if i % 2 == 0:
                labels['cat:kick'] = 1
            self.items.append(dict(id=f'fsd50k-eval:{i}', artist=f'group{i}', labels=labels))
            (self.work / f'audio/{i}.wav').write_bytes(b'toy')
        (self.folder / 'eval.json').write_text(json.dumps(dict(items=self.items)))
        self.keys = {'source:' + tag: tag for tag in LABELS}
        self.seconds = {item['id']: 2 for item in self.items}
        self.identity = annotation_identity(self.items, self.keys)
        self.input = input_identity(self.work, self.items)
        support = {key: sum(item['labels']['cat:' + tag] == 1 for item in self.items)
                   for key, tag in self.keys.items()}
        self.enterContext(patch.multiple('verify_astra', CLIPS=20, GROUPS=20, ANNOTATIONS=self.identity,
                                         SUPPORT=digest(json.dumps(support, sort_keys=True).encode())))
        self.enterContext(patch.dict(AGENT_SHA256))

    def export(self, found=18, extra=False):
        def predictions(n):
            return {uid: ['bell'] if i < n else [] for i, uid in enumerate(self.seconds)}
        runs = [*RUNS, 'release'] if extra else list(RUNS)
        for run, n in zip(runs, [10, 15, 19, 20]):
            tags = predictions(n)
            measured = count(self.items, self.seconds, tags, self.keys)
            policy = BASE if run == 'before' else {k: digest((run + k).encode()) for k in BASE}
            report = dict(measured, clips=20, complete=True, unscoredClips=0, mode='full', set='eval-files',
                          clapBackend='cpu', clapAudio=['file'], scope=SCOPE, models=MODELS, policyFiles=policy,
                          shortClipRevision='toy', learnedRevision='toy', taggerRevision='toy',
                          durations={k: 20 if k == 'oneShots' else 0 for k in PARTS[1:]},
                          inputIdentity=self.input, annotationIdentity=self.identity, reliableOnly=False, withNames=False)
            displayed = {uid: ['source:' + tag for tag in row] for uid, row in tags.items()}
            (self.folder / f'{run}.json').write_text(json.dumps(report))
            (self.folder / f'{run}-labels.json').write_text(json.dumps(displayed))
        compile_runs(self.work, self.output, ['eval'], runs, full_only=True)
        answers = predictions(found)
        AGENT_SHA256[MIXED.folder] = digest(answer_bytes(answers))
        lock = dict(prompt=digest(MIXED.prompt.encode()), batchSize=BATCH_SIZE, parts=[[]] * 29,
                    clips={uid: dict(uid=uid, seconds=2) for uid in self.seconds})
        with (patch('compare_astra.check_lock', return_value=lock), patch('compare_astra.require_public'),
              patch('compare_astra.collect', return_value=answers), patch('builtins.print')):
            evaluate(self.work, self.output, runs, 'agents')

    def test_only_a_strict_win_over_the_best_counts(self):
        for found, winner in [(18, False), (19, False), (20, True)]:
            with self.subTest(found=found):
                self.export(found)
                result = verify_release(self.output)
                self.assertEqual(result['bestLocalRuns'], ['phase5'])
                self.assertIs(result['replaceWithAstra'], winner)

    def test_explicit_fallback_must_also_lose(self):
        self.export(20, extra=True)
        with self.assertRaisesRegex(ValueError, 'extra local'):
            verify_release(self.output)
        result = verify_release(self.output, extra_run='release')
        self.assertFalse(result['replaceWithAstra'])
        self.assertEqual(result['bestLocalRuns'], ['release'])

    def test_secondary_or_partial_reports_cannot_authorize_replacement(self):
        self.export()
        path = self.output / 'astra.json'
        original = json.loads(path.read_text())
        for key, value in [('dataset', 'test-hit'), ('source', 'api'), ('lockSha256', 'other'),
                           ('answersSha256', 'changed'), ('sessionAnswersSha256', 'changed'), ('clips', 19),
                           ('comparisons', {'before': original['comparisons']['before']}),
                           ('higherMicroF1ThanEveryLocalRun', True)]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                path.write_text(json.dumps({**original, key: value}))
                verify_release(self.output)

    def test_mismatched_protocol_or_files(self):
        self.export()
        for key, path in {'learned': 'public/sound-model/learned.json', 'shortClip': 'public/sound-model/short-clip.json',
                          'policy': 'src/audio/taggerPolicy.json'}.items():
            location = self.work / path
            location.parent.mkdir(exist_ok=True, parents=True)
            location.write_bytes(('phase5' + key).encode())
        verify_release(self.output, checkout=self.work)
        location.write_bytes(b'stale')
        with self.assertRaisesRegex(ValueError, 'checkout'):
            verify_release(self.output, checkout=self.work)
        path = self.output / 'protocol.json'
        report = json.loads(path.read_text())
        report['versions']['phase5']['policyFiles']['learned'] = BASE['learned']
        path.write_text(json.dumps(report))
        with self.assertRaisesRegex(ValueError, 'Unmatched replay'):
            verify_release(self.output)

    def test_only_full_mixed_references_are_eligible(self):
        self.export()
        with patch('verify_astra.SUPPORT', 'wrong'), self.assertRaisesRegex(ValueError, 'reference support'):
            verify_release(self.output)
        path = self.output / 'protocol.json'
        original = json.loads(path.read_text())
        for key, value in [('mode', 'fast'), ('dataset', 'test-hit'), ('input', 'a' * 64),
                           ('annotations', 'a' * 64), ('groups', 21)]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                alternate = {**original['comparisons'][0], key: value}
                path.write_text(json.dumps({**original, 'comparisons': [alternate]}))
                verify_release(self.output)

    def test_recompute_scores_instead_of_trusting_rounded_outputs_or_totals(self):
        self.export()
        for filename, field in [('scores.csv', 'f1'), ('tags.csv', 'negatives'), ('astra-tags.csv', 'after_fp')]:
            with self.subTest(filename=filename):
                path = self.output / filename
                original = path.read_bytes()
                with path.open(newline='') as f:
                    rows = list(csv.DictReader(f))
                rows[0][field] = '1'
                write_csv(path, rows)
                with self.assertRaises(ValueError):
                    verify_release(self.output)
                path.write_bytes(original)
        path = self.output / 'astra.json'
        report = json.loads(path.read_text())
        report['comparisons']['before']['parts']['all']['after']['macroF1'] = 1
        path.write_text(json.dumps(report))
        with self.assertRaisesRegex(ValueError, 'macroF1'):
            verify_release(self.output)


if __name__ == '__main__':
    unittest.main()
