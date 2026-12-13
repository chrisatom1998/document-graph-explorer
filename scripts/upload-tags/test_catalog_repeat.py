"""A new sealed listening run can be audited without the original answers."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from astra import digest
from catalog_listen import PROMPT, canonical
from catalog_score import load_decisions, read_answers


class TestRepeat(unittest.TestCase):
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
