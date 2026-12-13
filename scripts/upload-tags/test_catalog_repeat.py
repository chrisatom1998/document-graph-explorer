"""A new sealed listening run can be audited without the original answers."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from astra import digest
from catalog_listen import PROMPT, canonical
from catalog_score import audio_fingerprint, load_decisions, read_answers, same_replay


class TestRepeat(unittest.TestCase):
    def test_moving_workspaces_preserves_only_the_portable_audio_identity(self):
        rows = [{'id': 'set:one'}, {'id': 'set:two'}]
        with tempfile.TemporaryDirectory() as tmp:
            left, right = Path(tmp) / 'left', Path(tmp) / 'right'
            for base in (left, right):
                (base / 'audio').mkdir(parents=True)
                (base / 'audio/one.wav').write_bytes(b'a')
                (base / 'audio/two.wav').write_bytes(b'bc')
            cache, content = audio_fingerprint(left, 'eval', rows)
            other, moved = audio_fingerprint(right, 'eval', rows)
            self.assertNotEqual(cache, other)
            self.assertEqual(content, moved)
            self.assertNotEqual(content, audio_fingerprint(right, 'eval', rows[::-1])[1])
            # Concatenated bytes stay unchanged, file boundaries change.
            (right / 'audio/one.wav').write_bytes(b'ab')
            (right / 'audio/two.wav').write_bytes(b'c')
            self.assertNotEqual(content, audio_fingerprint(right, 'eval', rows)[1])

    def test_replay_still_requires_exact_display_and_annotations(self):
        archived = dict(input='original', annotations='truth', displaySha256={'before': 'a', 'release': 'b'},
                        timbreSha256=None)
        new = dict(archived, input='moved')
        self.assertTrue(same_replay(new, archived))
        for key in ('annotations', 'displaySha256', 'timbreSha256'):
            self.assertFalse(same_replay(dict(new, **{key: 'wrong'}), archived))
        self.assertFalse(same_replay({}, {}))

    def test_separate_digests_for_a_new_answer_and_the_original(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            folder = root / 'catalog-listening/eval'
            folder.mkdir(parents=True)
            lock = canonical(dict(cohort='eval', prompt=PROMPT, parts=[['A']],
                                  clips={'A': dict(uid='a')}))
            (folder / 'lock.json').write_bytes(lock)
            (root / 'sessions.json').write_bytes(canonical(dict(eval=dict(
                lockSha256=digest(lock), groups=1, clips=1))))
            (root / 'answers.json').write_bytes(canonical(dict(eval=digest(canonical({'a': []})))))
            answers = canonical({'a': ['bongo']})
            (folder / 'answers.json').write_bytes(answers)
            args = root, 'eval', {'bongo': 'effect:bongo'}
            with patch('catalog_score.ARCHIVE', root):
                with self.assertRaisesRegex(ValueError, 'digest'):
                    read_answers(*args)
                self.assertEqual(read_answers(*args, repeat_sha=digest(answers)), {'a': {'effect:bongo'}})
                (folder / 'answers.json').write_bytes(canonical({'a': []}))
                with self.assertRaisesRegex(ValueError, 'digest'):
                    read_answers(*args, repeat_sha=digest(answers))

    def test_new_comparison_needs_no_old_listening_file(self):
        source = [dict(dataset='eval', id='a', labels={'effect:bongo': 1}, localOnly=False)]
        local = {'before': {'a': set()}, 'release': {'a': {'effect:bongo'}}}
        with patch('catalog_score.local', return_value=(local, {})), patch('catalog_score.prior') as prior:
            args = None, 'eval', source, {}, {'bongo': 'effect:bongo'}
            _, decisions, _, selected = load_decisions(*args, {'a': set()}, direct_only=True)
            self.assertEqual(set(decisions), {'before', 'release', 'catalog'})
            self.assertEqual(decisions['catalog'], {'a': set()})
            self.assertIsNone(selected)
            with self.assertRaisesRegex(ValueError, 'Mismatched'):
                load_decisions(*args, {}, direct_only=True)
            prior.assert_not_called()
