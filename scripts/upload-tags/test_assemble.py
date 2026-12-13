"""Check inference routing and reproduction assembly without downloading weights."""
import json
import tempfile
import unittest
from pathlib import Path

from assemble import add_foley, candidates, select, sha


class AssemblyTests(unittest.TestCase):
    def test_centroids_preserve_background_and_existing_heads(self):
        old = dict(group='production', label='bitcrushed')
        bank = dict(k=5, background='existing', heads=[old])
        learned = dict(heads=[], neighbours=bank)
        foley = dict(group='source', label='foley', centroidK=2, throughSeconds=30)
        updated = add_foley(learned, [foley])
        self.assertEqual(updated['neighbours'], {**bank, 'heads': [old, foley]})
        self.assertEqual(bank['heads'], [old])
        with self.assertRaises(ValueError):
            add_foley(updated, [foley])
        with self.assertRaises(ValueError):
            add_foley(learned, [old])

    def test_song_fallback_and_stable_detector_order(self):
        old = dict(group='source', label='voice', threshold=.75)
        keep = dict(group='source', label='piano', threshold=.85)
        model = dict(revision='original', heads=[old, keep])
        replacement = dict(group='source', label='voice', threshold=.80)
        extra = dict(group='source', label='guitar', threshold=.9)
        result = select(model, [extra, replacement], ['voice', 'guitar'], keep_songs=True)
        self.assertEqual(result['heads'], [dict(replacement, longTrack=old), keep, dict(extra, longTrack=None)])
        self.assertEqual(model, dict(revision='original', heads=[old, keep]))
        self.assertEqual(select(model, [replacement], ['voice'])['heads'], [replacement, keep])

    def test_invalid_or_unreviewed_substitutions(self):
        head = dict(group='source', label='voice')
        model = dict(revision='original', heads=[head])
        for pool, selection in [([], ['voice']), ([head, head], ['voice']), ([head], ['voice', 'voice']),
                                ([dict(head, group='production')], ['voice'])]:
            with self.assertRaises(ValueError):
                select(model, pool, selection, keep_songs=True)

    def test_maybe_override_keeps_original_song_tier_and_frozen_candidate(self):
        original = dict(group='source', label='voice', threshold=.5)
        model = dict(revision='original', heads=[original])
        sample = dict(original, threshold=.74)
        result = select(model, [sample], ['voice'], keep_songs=True, maybe=['voice'])
        self.assertEqual(result['heads'], [dict(sample, maybe=True, longTrack=original)])
        self.assertNotIn('maybe', original)
        self.assertNotIn('maybe', sample)
        for invalid in (['unknown'], ['voice', 'voice']):
            with self.assertRaises(ValueError):
                select(model, [sample], ['voice'], keep_songs=True, maybe=invalid)

    def test_pinned_base_encoder_and_candidate_bytes(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            path = folder / 'candidates.json'
            path.write_text('[]\n')
            proof = dict(baseSha256='original', encoder=dict(sha256='encoder'), candidatesSha256=sha(path))
            (folder / 'provenance.json').write_text(json.dumps(proof))
            self.assertEqual(candidates(folder, 'original', 'encoder'), [])
            for base, encoder in [('different', 'encoder'), ('original', 'different')]:
                with self.assertRaises(ValueError):
                    candidates(folder, base, encoder)
            path.write_text('[]')
            with self.assertRaises(ValueError):
                candidates(folder, 'original', 'encoder')


if __name__ == '__main__':
    unittest.main()
