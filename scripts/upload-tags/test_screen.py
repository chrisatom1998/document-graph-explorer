"""Validation-only screening and simulated listener feedback."""
import json
import tempfile
import unittest
from pathlib import Path

from feedback import replay
from screen import load, screen
from train import encoder


def clip(uid, artist, label, score=.2):
    return dict(id=uid, group=artist, labels={'source:guitar': label}, duration=2,
                clap=[dict(embedding=[1] + [0] * 511)], clapAudio='file',
                tagger=[dict(scores=[score])])


class ScreenTest(unittest.TestCase):
    def test_rejects_evaluation_sets(self):
        for name in ['eval', 'drum-hit', 'test-solo', 'songs', 'test-loop']:
            with self.subTest(name=name), self.assertRaises(ValueError):
                load(Path('.'), name)

    def test_omit_ambiguous_negatives_after_caching(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            (work / 'cache').mkdir()
            (work / 'valid-hit').mkdir()
            item = dict(id='a', artist='one', labels={'cat:guitar': 1})
            path = work / 'valid-hit/valid-hit.json'
            path.write_text(json.dumps(dict(items=[item])))
            digest = encoder()['sha256'][:8]
            cached = work / 'cache' / f'valid-hit-files.abc.{digest}-test.jsonl'
            row = clip('a', 'one', 1)
            row['labels']['source:percussion'] = 0
            cached.write_text(json.dumps(row) + '\n')
            wasm = work / 'cache' / f'valid-hit-files.abc.{digest}-wasm-test.jsonl'
            wasm.write_text(cached.read_text())
            self.assertEqual(load(work, 'valid-hit')[0]['labels'], {'source:guitar': 1})
            path.write_text(json.dumps(dict(items=[item, item])))
            with self.assertRaises(ValueError):
                load(work, 'valid-hit')

    def test_screen_separates_tail_and_repeat_from_one_shots(self):
        hit = clip('a', 'first', 0)
        tail = dict(clip('b', 'second', 1), duration=15, tail=dict(scores=[.9]))
        loop = dict(clip('c', 'third', 1, .9), duration=35)
        loop['tagger'] += [dict(scores=[.1]), dict(scores=[.01])]
        rows = {r['length']: r for r in screen([hit, tail, loop], [], [], ['cat:guitar'])}
        self.assertEqual(set(rows), {'hit', 'medium', 'loop'})
        self.assertEqual(rows['medium']['strategies']['base']['tp'], 0)
        self.assertEqual(rows['medium']['strategies']['tail']['tp'], 1)
        self.assertEqual(rows['loop']['strategies']['two']['cutoff'], .1)

    def test_simulation_never_uses_self_or_same_uploader(self):
        a, b = clip('a', 'one', 1), clip('b', 'one', 1)
        self.assertEqual(replay([a, b], {'a': [], 'b': []})['changes'], {})
        c = clip('c', 'two', 0)
        changes = replay([a, b, c], {'a': [], 'b': [], 'c': []})['changes']
        self.assertEqual(changes['source:guitar']['after']['tp'], 0)
        self.assertEqual(changes['source:guitar']['after']['fp'], 1)

    def test_simulation_abstains_on_conflicting_feedback(self):
        a, b, c = clip('a', 'one', 1), clip('b', 'two', 0), clip('c', 'three', 1)
        shown = {'a': [], 'b': ['source:guitar'], 'c': ['source:guitar']}
        self.assertEqual(replay([a, b, c], shown)['changes'], {})


if __name__ == '__main__':
    unittest.main()
