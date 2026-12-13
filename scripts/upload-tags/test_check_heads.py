"""Offline checks for the post-freeze classifier diagnostics. No audio or trained weights."""
import csv
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_heads as ch

VECTOR = [1.] + [0.] * 511


def clip(seconds, start_times, *vectors, **labels):
    return dict(duration=seconds, labels=labels, clap=[
        dict(start=t, end=min(t + 10, seconds), embedding=v) for t, v in zip(start_times, vectors, strict=True)])


def head(label, **extra):
    return dict(group=ch.target_group(label), label=label, weights=VECTOR, bias=0, threshold=.6, **extra)


class CheckHeadsTests(unittest.TestCase):
    def test_silent_windows_and_one_shot_fallback(self):
        rows = [clip(2.25, [0], VECTOR), clip(2.2501, [0], VECTOR), clip(15, [0, 5], VECTOR, None),
                clip(17, [0, 5, 7], VECTOR, None, VECTOR), clip(1, [0], None)]
        raw, idx, scheduled, shots = ch.windows(rows, False)
        self.assertEqual(scheduled.tolist(), [1, 1, 2, 3, 1])
        model = head('voice', minWindows=2)
        args = (False, ch.unit(raw), idx, scheduled, shots)
        pred, hit, route = ch.measure(model, *args)
        self.assertEqual((hit, route), (None, 'off'))
        self.assertEqual(pred.tolist(), [False, True, False, True, False])
        old = head('voice', oneShot=True, maybe=True)
        pred, hit, route = ch.measure(dict(model, longTrack=old), *args)
        self.assertEqual((ch.tier(hit), route), ('maybe', 'prior'))
        self.assertEqual(pred.tolist(), [True, True, False, True, False])
        new = dict(model, oneShot=True, longTrack=old, threshold=.99)
        pred, hit, route = ch.measure(new, *args)
        self.assertEqual((hit, route), (new, 'direct'))
        self.assertFalse(pred.any())
        with self.assertRaisesRegex(ValueError, 'fallback'):
            ch.measure(dict(model, longTrack=dict(old, label='flute')), *args)
        with self.assertRaisesRegex(ValueError, 'classifier'):
            ch.measure(dict(new, threshold=float('nan')), *args)

    def test_rejects_partial_or_incorrect_windows_and_wrong_durations(self):
        with self.assertRaises(ValueError):
            ch.windows([clip(15, [0], VECTOR)], False)
        with self.assertRaisesRegex(ValueError, 'Incorrect full-scan'):
            ch.windows([clip(15, [0, 4], VECTOR, VECTOR)], False)
        with self.assertRaisesRegex(ValueError, 'duration'):
            ch.windows([clip(2.251, [0], VECTOR)], True)

    def test_synth_notes_and_loops_use_current_head_and_one_vote_per_clip(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)
            base, candidate = path / 'base', path / 'candidate'
            old = dict(head('synthesizer', oneShot=True), threshold=.99)
            current = head('synthesizer', longTrack=old)
            for folder, model in [(base, old), (candidate, current)]:
                folder.mkdir()
                target = folder / 'learned.json'
                target.write_text(json.dumps(dict(encoder=ch.encoder()['id'], heads=[model])))
                (folder / 'manifest.json').write_text(json.dumps({'sha256': {'learned.json': ch.sha(target)}}))
            positive, negative = [{'source:synthesizer': value} for value in (1, 0)]
            notes = [clip(4, [0], VECTOR, **positive), clip(4, [0], None, **negative)]
            starts = range(0, 26, 5)
            loops = [clip(35, starts, None, None, None, None, None, VECTOR, **positive),
                     clip(35, starts, *([VECTOR] * 6), **negative),
                     clip(35, starts, *([None] * 6), **positive)]
            selection = dict(learned=['synthesizer', 'voice'], short=['organ'], centroids=['foley'])
            with patch.object(ch, 'inputs', side_effect=[notes, loops]) as load, \
                    patch.object(ch, 'LEARNED', ch.sha(base / 'learned.json')):
                rows = list(ch.evaluate(path, base, candidate, selection, synth_only=True))
            self.assertEqual([c.args[1] for c in load.call_args_list], ['test-note', 'test-loop'])
            self.assertEqual(len(rows), 4)
            self.assertTrue(all(r['part'] == 'all' and r['label'] == 'synthesizer' for r in rows))
            self.assertTrue(all(r['tp'] == 0 for r in rows if r['run'] == 'before'))
            note, loop = [r for r in rows if r['run'] == 'candidate']
            self.assertEqual((note['clips'], note['maxScheduled'], note['f1']), (2, 1, 1.))
            self.assertEqual((loop['clips'], loop['minScheduled'], loop['maxScheduled']), (3, 6, 6))
            self.assertEqual((loop['tp'], loop['fp'], loop['fn'], loop['f1']), (1, 1, 1, .5))
            self.assertEqual((loop['threshold'], loop['oneShotRoute']), (.6, 'prior'))

    def test_rejects_unselected_synth_wrong_duration_and_missing_final_window(self):
        with self.assertRaisesRegex(ValueError, 'sustained synthesizer'):
            list(ch.evaluate(None, None, None, dict(learned=[]), synth_only=True))
        with self.assertRaisesRegex(ValueError, 'duration'):
            ch.windows([clip(4, [0], VECTOR)], False, expected_seconds=35)
        with self.assertRaises(ValueError):
            ch.windows([clip(35, range(0, 25, 5), *([VECTOR] * 5))], False, expected_seconds=35)
        with self.assertRaisesRegex(ValueError, 'duration'):
            ch.windows([clip(35, range(0, 26, 5), *([VECTOR] * 6))], False)
        for seconds in (2.25, 61):
            with self.assertRaisesRegex(ValueError, 'duration'):
                ch.windows([], False, expected_seconds=seconds)

    def test_rejects_different_nsynth_references_even_if_the_replay_matches(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)
            (path / 'test-note').mkdir()
            items = [dict(id=str(i), artist='group', labels={'cat:synthesizer': 0}) for i in range(382)]
            (path / 'test-note/test-note.json').write_text(json.dumps(dict(items=items)))
            keys = {'source:synthesizer': 'synthesizer'}
            report = dict(clapBackend='cpu', clips=382, current=keys, models={'clap': ch.encoder()['sha256']},
                          annotationIdentity=ch.annotation_identity(items, keys, sparse=True))
            with patch.object(ch, 'load', return_value=report), self.assertRaisesRegex(ValueError, 'evaluation inputs'):
                ch.inputs(path, 'test-note')

    def test_aggregate_output_prior_absences_aliases_and_short_scaling(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)
            base, candidate = path / 'base', path / 'candidate'
            label = 'vocal breath'
            old = head(label, oneShot=True, maybe=True)
            for folder in (base, candidate):
                folder.mkdir()
                learned = [old] if folder == base else [dict(head(label), threshold=.99, longTrack=old)]
                model = dict(encoder=ch.encoder()['id'], heads=learned)
                short = dict(version=1, kind='short-clip-heads', blocks=['clapRepeat'], maxSeconds=2.25,
                             eventFeatures='event-shape-v1', clapEncoder=ch.encoder()['id'],
                             mean=[.8] * 512, std=[1.] * 512, heads=[] if folder == base else [head('organ')])
                digests = {}
                for name, value in [('learned.json', model), ('short-clip.json', short)]:
                    (folder / name).write_text(json.dumps(value))
                    digests[name] = ch.sha(folder / name)
                (folder / 'manifest.json').write_text(json.dumps(dict(sha256=digests)))
            samples = [clip(1, [0], VECTOR, **{'source:breath': 1}), clip(4, [0], VECTOR, **{'source:breath': 0})]
            hits = [clip(1, [0], VECTOR, **{'source:organ': 1})]
            selection = dict(learned=[label, 'synthesizer'], short=['organ'])
            with patch.object(ch, 'inputs', side_effect=[samples, hits]), \
                    patch.object(ch, 'LEARNED', ch.sha(base / 'learned.json')), \
                    patch.object(ch, 'SHORT', ch.sha(base / 'short-clip.json')):
                rows = list(ch.evaluate(path, base, candidate, selection))
            self.assertEqual(len(rows), 8)
            result = {(r['label'], r['run'], r['part']): r for r in rows}
            self.assertEqual(result[label, 'before', 'all']['fp'], 1)
            self.assertEqual(result[label, 'candidate', 'all']['f1'], 1)
            self.assertEqual(result[label, 'candidate', 'oneShots']['tier'], 'maybe')
            self.assertEqual(result[label, 'candidate', 'longer']['negatives'], 1)
            self.assertEqual(result['organ', 'before', 'all']['tier'], 'off')
            self.assertEqual(result['organ', 'candidate', 'all']['oneShotRoute'], 'direct')
            self.assertEqual(result['organ', 'candidate', 'all']['fn'], 1)
            ch.write_csv(path / 'heads.csv', rows)
            with (path / 'heads.csv').open() as stream:
                self.assertEqual(list(csv.DictReader(stream))[-1]['precision'], '')

    def test_matches_frozen_reference_and_cpu_cache(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)
            (path / 'test-hit').mkdir()
            items = [dict(id=str(i), artist='group', labels={'cat:organ': 0}) for i in range(502)]
            (path / 'test-hit/test-hit.json').write_text(json.dumps(dict(items=items)))
            digest = ch.encoder()['sha256']
            report = dict(clapBackend='cpu', clips=502, current={'source:organ': {}}, inputIdentity='sample',
                          annotationIdentity='stale', models={'clap': digest, 'tagger': '12345678'})
            with patch.object(ch, 'load', return_value=report), self.assertRaisesRegex(ValueError, 'evaluation inputs'):
                ch.inputs(path, 'test-hit')
            report['annotationIdentity'] = ch.annotation_identity(items, {'source:organ': 'organ'}, sparse=True)
            (path / 'cache').mkdir()
            file = path / 'cache' / f'test-hit-files.sample.{digest[:8]}-12345678.shard-0-of-1.jsonl'
            rows = [dict(id=r['id'], group='group', clapAudio='file', labels={'source:organ': 1}) for r in items]
            with patch.object(ch, 'load', return_value=report):
                with self.assertRaisesRegex(ValueError, 'stale evaluation cache'):
                    ch.inputs(path, 'test-hit')
                file.write_text('\n'.join(json.dumps(row) for row in rows))
                self.assertEqual(ch.inputs(path, 'test-hit')[0]['labels'], {'source:organ': 0})


if __name__ == '__main__':
    unittest.main()
