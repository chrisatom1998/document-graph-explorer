"""Offline checks for the two new acoustic contrasts."""
from collections import Counter
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch
import wave

import catalog_winds as winds


class TestWinds(unittest.TestCase):
    def test_distinct_parts_and_shared_group(self):
        paths = [f'01_AudioAndAnnotations/c{i:02d}/{folder}/{part}.wav'
                 for i in range(10) for folder in ('tracks', 'tracks_normalized')
                 for part in (*winds.SAX, '01_ob', '01_as')]
        rows = list(winds.sax_pairs(reversed(paths)))
        self.assertEqual(len(rows), 20)
        self.assertEqual({r[2] for r in rows}, {'orchestra:' + winds.rank('winds')[:16]})
        self.assertEqual(Counter(r[1] for r in rows), {k: 5 for k in winds.SAX.values()})
        for first, second in zip(rows[::2], rows[1::2]):
            self.assertIn('/tracks/', first[0])
            self.assertEqual(first[0].split('_')[:-1], second[0].split('_')[:-1])
            self.assertEqual(winds.labels(first[1]), {'cat:saxophone': 1})
            self.assertEqual(winds.labels(second[1]), {'cat:saxophone': 0})
        with self.assertRaisesRegex(ValueError, 'Missing matched wind'):
            list(winds.sax_pairs(paths[1:]))

    def test_matching_notes_despite_sharps_and_transposition(self):
        self.assertEqual(winds.contour(['B2', 'C3', 'D3sharp', 'G3', 'F3sharp']),
                         winds.contour(['C6', 'C6sharp', 'E6', 'G6sharp', 'G6']))
        with self.assertRaisesRegex(ValueError, 'Invalid musical notes'):
            winds.contour(['C6', 'C6sharp', 'E6', 'G6sharp', 'X6'])

    def test_matched_performers(self):
        paths = [f'data/subject_s{i:02d}/{mode}_recordings/s{i:02d}_trial{t}_C{o}_C{o}_C{o}_{a}{o}_{b}{o}.wav'
                 for i in range(34) for mode, o in [('sing', 3), ('whistle', 6)]
                 for t, (a, b) in enumerate([(a, b) for a in 'CDEFGAB' for b in 'CDEFGAB'][:45])]
        pairs = list(winds.whistle_pairs(paths))
        self.assertEqual(list(winds.whistle_pairs(reversed(paths))), pairs)
        self.assertEqual(len(pairs), 20)
        self.assertEqual(len({r[2] for r in pairs}), 10)
        for first, second in zip(pairs[::2], pairs[1::2]):
            self.assertEqual(first[2], second[2])
            self.assertEqual(first[0].split('_trial')[1].split('_')[0], second[0].split('_trial')[1].split('_')[0])
            self.assertEqual(winds.labels(first[1]), {'cat:whistle': 0})
            self.assertEqual(winds.labels(second[1]), {'cat:whistle': 1})
        with self.assertRaisesRegex(ValueError, 'Missing matched melodies'):
            list(winds.whistle_pairs([p for p in paths if '/sing_' in p]))

    def test_discard_entire_stimulus(self):
        source = io.BytesIO()
        half = 48000 * 11 // 2
        with wave.open(source, 'wb') as wav:
            wav.setparams((2, 2, 48000, 0, 'NONE', 'not compressed'))
            wav.writeframes(b'a' * (4 * half) + b'b' * (4 * half) + b'c' * 4000)
        trimmed, duration = winds.response(source.getvalue())
        self.assertGreater(duration, 11)
        with wave.open(io.BytesIO(trimmed)) as wav:
            self.assertEqual(wav.getnframes(), half)
            self.assertEqual(wav.readframes(half), b'b' * (4 * half))

    def test_corruption_and_repeated_audio(self):
        with self.assertRaisesRegex(ValueError, 'Changed archive'):
            list(winds.ranges(b'other', 'winds'))
        with patch.object(winds, 'extract') as extract, self.assertRaisesRegex(ValueError, 'Bad ZIP descriptor'):
            winds.convert(b'x' * 32, dict(library='imitation', size=32, crc=0, compressed=2, expanded=4), None)
        extract.assert_not_called()
        row = dict(id='one', sourceSha256='old', pcmSha256='pcm', labels={'cat:whistle': 0},
                   library='imitation', kind='sing', cropped=True, startSeconds=5.5, seconds=5.5, sourceSeconds=11.2)
        allowed = {'cat:whistle'}
        winds.check([row], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'another set'):
            winds.check([row], {'pcm'}, allowed)
        with self.assertRaisesRegex(ValueError, 'Unexpected truth'):
            winds.check([dict(row, kind='whistle')], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'Unexpected response'):
            winds.check([dict(row, startSeconds=0)], set(), allowed)

    def test_changed_licence_fails_before_sampling(self):
        record = dict(metadata=dict(license=dict(id='cc-by-nc-4.0')), files=[])
        with patch.object(Path, 'read_text', return_value='{"sources":{}}'), \
                patch.object(winds, 'ORCHESTRA_CREDITS', winds.digest({})), \
                patch.object(winds, 'fetch', return_value=json.dumps(record).encode()) as fetch:
            with self.assertRaisesRegex(ValueError, 'licence'):
                winds.sources(Path('.'), Path('.'))
            self.assertEqual(fetch.call_count, 1)


if __name__ == '__main__':
    unittest.main()
