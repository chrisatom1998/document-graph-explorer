"""Check duration balancing, PCM identity and inherited annotations without NSynth."""
import json
import tempfile
import unittest
import wave
from collections import Counter
from pathlib import Path

from phrases import RATE, assignments, build, prefix


def loop(artist, pitch):
    return dict(id=f'nsynth:valid-loop-{artist}-{pitch:03}-100', artist=artist,
                labels={'cat:mallet instrument': 1, 'cat:piano': 0})


def write_pcm(path, pcm, rate=RATE):
    with wave.open(str(path), 'wb') as out:
        out.setparams((1, 2, rate, len(pcm) // 2, 'NONE', 'not compressed'))
        out.writeframes(pcm)


# Distinct samples in each of the five seconds.
PHRASE = b''.join(bytes([i, 0]) * RATE for i in range(1, 6))


class PhraseTests(unittest.TestCase):
    def test_balance_is_per_family_source_and_reproducible(self):
        groups = ['bass_electronic', 'bass_synthetic', 'synth_lead_synthetic']
        rows = [loop(group + f'_{i % 3:03}', 50 + i) for group in groups for i in range(12)]
        ordered = list(assignments(rows, 'valid'))
        self.assertEqual(ordered, list(assignments(rows[::-1], 'valid')))
        for group in groups:
            counts = Counter(seconds for item, seconds in ordered if item['artist'].rsplit('_', 1)[0] == group)
            self.assertEqual(counts, {10: 3, 15: 3, 20: 3, 25: 3})

    def test_rejects_duplicate_cross_split_or_mismatched_instruments(self):
        a = loop('mallet_acoustic_010', 55)
        for rows in [[], [a, a], [dict(a, artist='mallet_acoustic_002')],
                     [dict(a, id=a['id'].replace('valid-', 'test-'))]]:
            with self.assertRaises(ValueError):
                list(assignments(rows, 'valid'))

    def test_rejects_changes_even_beyond_the_retained_audio(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'loop.wav'
            for pcm, rate in [(PHRASE * 6, RATE), (PHRASE * 7, 44100),
                              ((PHRASE * 7)[:-2] + b'\0\0', RATE)]:
                write_pcm(path, pcm, rate)
                with self.assertRaises(ValueError):
                    prefix(path, 10)

    def test_exact_prefix_and_sparse_labels_survive_a_repeat_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            audio = work / 'audio'
            audio.mkdir()
            source = work / 'valid-loop' / 'valid-loop.json'
            source.parent.mkdir()
            items = [loop('mallet_acoustic_003', i) for i in range(52, 56)]
            tags = ['mallet instrument', 'piano', 'percussion']
            source.write_text(json.dumps(dict(items=items, tags=tags)))
            for item in items:
                write_pcm(audio / (item['id'].removeprefix('nsynth:') + '.wav'), PHRASE * 7)
            expected = {10: 1, 15: 1, 20: 1, 25: 1}
            self.assertEqual(build(work, 'valid'), expected)
            self.assertEqual(build(work, 'valid'), expected)
            output = json.loads((work / 'valid-phrase' / 'valid-phrase.json').read_text())
            self.assertEqual(output['tags'], tags)
            self.assertEqual(len(output['items']), len(items))
            for i, item in enumerate(output['items']):
                self.assertIn(dict(item, id=item['id'].replace('-phrase-', '-loop-')), items)
                self.assertNotIn('cat:percussion', item['labels'])
                path = audio / (item['id'].removeprefix('nsynth:') + '.wav')
                with wave.open(str(path), 'rb') as wav:
                    self.assertEqual(wav.getparams()[:3], (1, 2, RATE))
                    self.assertEqual(wav.readframes(35 * RATE), PHRASE * (2 + i))
            path.write_bytes(b'different data')
            with self.assertRaisesRegex(ValueError, 'overwrite'):
                build(work, 'valid')
            self.assertEqual(path.read_bytes(), b'different data')


if __name__ == '__main__':
    unittest.main()
