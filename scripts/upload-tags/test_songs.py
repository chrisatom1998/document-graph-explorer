import unittest

import numpy as np

from astra import MIXED, MUSIC, music_order
from songs import mix_variants


class TestSongSamples(unittest.TestCase):
    def test_same_backing_and_gain_with_both_stems_or_one_stem(self):
        stems = np.eye(4, dtype=np.float32)
        mix, no_drums, no_voice = list(mix_variants(stems))
        np.testing.assert_array_equal(mix[1], [8192] * 4)
        np.testing.assert_array_equal(no_drums[1], [0, 8192, 8192, 8192])
        np.testing.assert_array_equal(no_voice[1], [8192, 8192, 8192, 0])
        self.assertEqual(mix[2], {'cat:drums': 1, 'cat:voice': 1})
        self.assertEqual(no_drums[2], {'cat:drums': 0, 'cat:voice': 1})
        self.assertEqual(no_voice[2], {'cat:drums': 1, 'cat:voice': 0})

    def test_do_not_label_ambiguous_levels_or_accept_truncation(self):
        stems = [np.zeros(10) for _ in range(4)]
        stems[3][:] = .0002
        mix, no_drums, no_voice = list(mix_variants(stems))
        self.assertEqual(mix[2], {'cat:drums': 0})
        self.assertEqual(no_voice[2]['cat:voice'], 0)
        with self.assertRaisesRegex(ValueError, 'aligned'):
            list(mix_variants([*stems[:3], stems[3][:-1]]))

    def test_listeners_never_hear_two_variants_of_the_same_song(self):
        items = [dict(id=f'musdb:music-{i}-{suffix}') for i in range(20, 50)
                 for suffix in ['mix', 'drums', 'voice']]
        order = music_order(items)
        self.assertEqual(order, music_order(items[::-1]))
        self.assertEqual(MUSIC.prompt, MIXED.prompt)
        for start in range(0, 90, 10):
            part = [uid.rsplit('-', 1) for uid in order[start:start + 10]]
            self.assertEqual(len({song for song, _ in part}), 10)
            self.assertEqual({variant for _, variant in part}, {'drums', 'mix', 'voice'})
        for subset in [items[:-1], [*items[:-1], items[0]]]:
            with self.assertRaisesRegex(ValueError, 'three versions'):
                music_order(subset)


if __name__ == '__main__':
    unittest.main()
