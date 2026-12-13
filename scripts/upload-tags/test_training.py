"""Offline checks for the upload-tag selector and validation screen."""
import importlib.util
import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np

import prepare
import train
import fsd


class TrainingTests(unittest.TestCase):
    def test_wav_length_and_train_validation_pcm_separation(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            (work / 'audio').mkdir()
            for n, split in enumerate(('tune', 'eval', 'train')):
                (work / split).mkdir()
                part = 'eval' if split == 'eval' else 'dev'
                item = {'id': f'fsd50k-{part}:{n}'}
                (work / split / 'items.json').write_text(json.dumps({'items': [item]}))
                with wave.open(str(work / 'audio' / f'{n}.wav'), 'wb') as wav:
                    wav.setparams((1, 2, 44100, 441, 'NONE', 'not compressed'))
                    wav.writeframes(bytes([n % 2, 0]) * 441)
            with self.assertRaisesRegex(ValueError, 'identical PCM'):
                fsd.check_waveforms(work, train_only=True)
            self.assertEqual(json.loads((work / 'train/durations.json').read_text()), {'fsd50k-dev:2': .01})
            path = work / 'audio/2.wav'
            path.write_bytes(path.read_bytes()[:-8])
            with self.assertRaisesRegex(ValueError, 'Truncated'):
                fsd.inspect_wav(path)

    def test_selection_respects_all_exclusions_and_is_order_independent(self):
        rows = [{'fname': str(i), 'split': 'val' if i == 9 else 'train', 'labels': 'Laughter'} for i in range(10)]
        info = {r['fname']: dict(uploader='artist' + r['fname'], license=sorted(prepare.LICENSES)[0]) for r in rows}
        info['2']['license'] = 'other'
        info['3']['uploader'] = ''
        info['4']['uploader'] = info['9']['uploader']
        evaluation = {'5': dict(uploader=info['6']['uploader'])}
        with patch.object(prepare, 'reserved_rule', return_value=lambda clip, artist: clip == '7'):
            first = prepare.select(rows, info, evaluation)
            self.assertEqual(first, prepare.select(rows[::-1], info, evaluation))
        self.assertEqual({i['id'] for i in first}, {'fsd50k-dev:0', 'fsd50k-dev:1', 'fsd50k-dev:8'})
        self.assertTrue(all(i['labels']['cat:vocal laugh'] == 1 for i in first))

    def test_label_aliases_match_the_display(self):
        for tag in ('breath', 'vocal gasp', 'vocal breath'):
            self.assertEqual(prepare.target_labels([tag])['cat:vocal breath'], 1)
        self.assertEqual(prepare.target_labels(['vocal laugh'])['cat:vocal breath'], 0)

    def test_secondary_preserves_the_sample_and_uses_mapped_dev_labels(self):
        training, validation = self.splits()
        items = training['items'] + validation['items']
        a, b = items
        classes = {a['id']: ['Snare_drum', 'Church_bell'], b['id']: ['Percussion', 'Clapping']}
        before = json.dumps(items)
        tagged = train.secondary_rows(items, classes)
        self.assertEqual(json.dumps(items), before)
        self.assertEqual([i['id'] for i in tagged], [a['id'], b['id']])
        self.assertEqual(tagged[0]['labels'], {'cat:drums': 1, 'cat:bell': 1, 'cat:clap': 0})
        self.assertEqual(tagged[1]['labels'], {'cat:drums': 0, 'cat:bell': 0, 'cat:clap': 1})
        b['labels']['cat:clap'] = 'absent'
        with self.assertRaisesRegex(ValueError, 'Inconsistent'):
            train.secondary_rows(items, classes)

    def test_extended_targets_have_distinct_display_identities(self):
        all_tags = [t for tags in train.SCREENS.values() for t in tags]
        self.assertEqual(len(all_tags), len({train.display_key(tag) for tag in all_tags}))
        self.assertEqual(train.display_key('vocal breath'), 'source:breath')
        self.assertEqual(train.display_key('cymbal'), 'effect:cymbal')
        self.assertEqual(train.display_key('guitar'), 'source:guitar')
        self.assertEqual(train.target_group('voice'), 'source')
        self.assertEqual(train.target_group('kick'), 'production')
        with self.assertRaisesRegex(ValueError, 'Unknown'):
            train.target_group('missing')
        rows = [{'id': i, 'labels': {}} for i in ('a', 'b')]
        classes = {'a': ['Acoustic_guitar'], 'b': ['Electric_guitar']}
        for row in train.secondary_rows(rows, classes, train.EXTENDED):
            self.assertEqual(row['labels']['cat:guitar'], 1)
            self.assertEqual(row['labels']['cat:bass guitar'], 0)

    def splits(self):
        a = dict(id='fsd50k-dev:1', artist='freesound-user:a', labels=prepare.target_labels(['snare']),
                 license=sorted(prepare.LICENSES)[0])
        b = dict(id='fsd50k-dev:2', artist='freesound-user:b',
                 labels={**prepare.target_labels([]), 'cat:breath': 0, 'cat:vocal gasp': 0})
        meta = dict(source=prepare.SOURCE, revision=prepare.REVISION)
        training = dict(meta, split='train', seed=prepare.SEED, encoder=prepare.encoder(), items=[a])
        validation = dict(meta, split='dev, val', items=[b])
        return training, validation

    def test_splits_reject_contamination_and_incomplete_labels(self):
        training, validation = self.splits()
        a, b = training['items'][0], validation['items'][0]
        splits = {a['id']: 'train', b['id']: 'val'}
        train.validate_splits(training, validation, splits)
        for change in [dict(artist=a['artist'].upper()), dict(id=a['id']), dict(id='fsd50k-eval:3'), dict(labels={})]:
            with self.assertRaises(ValueError):
                train.validate_splits(training, dict(validation, items=[dict(b, **change)]), splits)
        with self.assertRaises(ValueError):
            train.validate_splits(dict(training, encoder={'id': 'other'}), validation, splits)

    def test_load_only_skips_known_silence_and_blocks_matching_features(self):
        training, validation = self.splits()
        a, b = training['items'][0], validation['items'][0]
        training['items'].append(dict(a, id='fsd50k-dev:3'))
        b['labels']['cat:vocal gasp'] = 1
        with tempfile.TemporaryDirectory() as root:
            work = Path(root)
            for name in ['train', 'tune', 'cache']:
                (work / name).mkdir()
            (work / 'dev.csv').write_text('fname,split\n1,train\n2,val\n3,train\n')
            (work / 'train/items.json').write_text(json.dumps(training))
            (work / 'tune/tune.json').write_text(json.dumps(validation))
            x, y = np.eye(2, 512).tolist()
            (work / 'train/embeddings.jsonl').write_text(json.dumps(dict(id=a['id'], embedding=x)))
            cache = work / 'cache' / ('tune-files.test.' + prepare.encoder()['sha256'][:8] + '-tagger.jsonl')
            row = dict(id=b['id'], group=b['artist'], duration=2.25, clapAudio='file', clap=[dict(embedding=y)])
            cache.write_text(json.dumps(row))
            with patch.object(train, 'silent', return_value=False), self.assertRaisesRegex(ValueError, 'Missing'):
                train.load(work, work)
            with patch.object(train, 'silent', return_value=True):
                _, val, _, _, _, _, short, skipped = train.load(work, work)
                self.assertEqual((val[0]['labels']['cat:vocal breath'], bool(short[0]), skipped), (1, True, 1))
                cache.write_text(json.dumps(dict(row, duration=15, clap=[dict(embedding=y), dict(embedding=None)])))
                _, _, _, windows, indices, totals, _, _ = train.load(work, work)
                self.assertEqual((len(windows), indices.tolist(), totals.tolist()), (1, [0], [2]))
                cache.write_text(json.dumps(dict(row, clap=[dict(embedding=x)])))
                with self.assertRaisesRegex(ValueError, 'Identical'):
                    train.load(work, work)

    def test_bad_features_fail_instead_of_becoming_negatives(self):
        for bad in [[1.], [0.] * 512, [float('nan')] * 512]:
            with self.assertRaises(ValueError):
                train.unit([bad], require_nonzero=True)
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'features.jsonl'
            path.write_text((json.dumps(dict(id='1')) + '\n') * 2)
            with self.assertRaisesRegex(ValueError, 'Duplicate'):
                train.read_rows([path])

    def test_normalization_maximum_and_silent_clip(self):
        vectors = train.unit(np.eye(2, 512) * 3)
        head = dict(weights=[-1., 1.] + [0.] * 510, bias=0.)
        probabilities = train.scores(head, vectors, [0, 0], 2)
        np.testing.assert_allclose(probabilities, [1 / (1 + np.exp(-1)), 0])

    def test_sustained_window_vote_is_retained_for_both_classifiers(self):
        high, low = np.eye(2, 512)
        head = dict(weights=[1., -1.] + [0.] * 510, bias=0., minWindows=2)
        # A single window, two, five and six windows, then one silent clip.
        windows = np.array([high, low, high, high] + [low] * 4 + [high] + [low] * 5)
        indices = np.repeat(np.arange(4), [1, 2, 5, 6])
        np.testing.assert_array_equal(train.scores(head, windows, indices, 5) > .5,
                                      [True, False, False, True, False])

    def test_silence_counts_toward_the_vote_range_but_cannot_vote(self):
        high, low = np.eye(2, 512)
        head = dict(weights=[1., -3.] + [0.] * 510, bias=1., minWindows=2)
        # A lone hit passes on a single window, fails on two or five with
        # silence, then passes again beyond the five-window vote range.
        windows = np.array([high, high, high, high, high, high, low])
        indices = np.array([0, 1, 2, 2, 3, 4, 4])
        totals = [1, 2, 4, 5, 6, 3]
        result = train.scores(head, windows, indices, len(totals), totals)
        np.testing.assert_array_equal(result > .5, [True, False, True, False, True, False])
        np.testing.assert_array_equal(result[[1, 3, 5]], [0., 0., 0.])
        with self.assertRaisesRegex(ValueError, 'scheduled window counts'):
            train.scores(head, windows, indices, len(totals), [1] * len(totals))

    def test_support_and_one_shot_screen(self):
        truth = np.ones(12, dtype=bool)
        artists = np.arange(12)
        short = artists < 4
        probs = np.full(12, .91)
        row = train.pick(truth, probs, short, artists)
        self.assertTrue(row['eligible'] and row['oneShot'])
        self.assertEqual(row['threshold'], .91)
        # Two short true positives do not prove a head safe on one-shots.
        probs[:2] = 0
        row = train.pick(truth, probs, short, artists)
        self.assertTrue(row['eligible'])
        self.assertFalse(row['oneShot'])
        self.assertEqual((row['tp'], row['fn']), (8, 4))
        self.assertFalse(train.pick(truth, probs, short, np.zeros(12))['eligible'])
        self.assertFalse(train.pick(truth, np.zeros(12), short, artists)['eligible'])

    @unittest.skipUnless(importlib.util.find_spec('sklearn'), 'training dependencies are optional in CI')
    def test_end_to_end_classifier_and_local_replay(self):
        y = np.arange(40) % 2 == 0
        x = np.zeros((40, 512))
        x[:, 0] = np.where(y, 1., -1.)
        old = dict(group='production', label='snare', bias=-1, weights=[0.] * 512, maybe=True, threshold=.5)
        candidate, result = train.fit_head('snare', y, x, (x, np.arange(40), 40), np.arange(40) < 10,
                                           np.arange(40), y, old)
        self.assertEqual(result['prior']['tp'], 0)
        self.assertEqual(result['best']['tp'], 20)
        self.assertTrue(candidate['oneShot'] and candidate['maybe'])
        base = dict(revision='base', heads=[old])
        merged = train.merge(base, [candidate])
        self.assertEqual(merged['heads'], [candidate])
        self.assertEqual(base['heads'], [old])
        self.assertNotEqual(base['revision'], merged['revision'])


if __name__ == '__main__':
    unittest.main()
