"""The application decision must follow the order in release.md, including ties."""
import unittest
from pathlib import Path

from astra_selection import load_selection
from verify_routing import decide

REPORTS = Path(__file__).resolve().parents[2] / 'docs/evaluations/upload-accuracy-2026-12-13'


def cohort(by_sound_tp=11, by_sound_fp=3, duration_tp=12):
    def result(tp, fp=3):
        return dict(tp=tp, fp=fp, fn=20 - tp)
    return dict(before=result(9, 4), release=result(10), bySound=result(by_sound_tp, by_sound_fp),
                keepUnder10Local=result(duration_tp))


class TestRouting(unittest.TestCase):
    def test_whole_model_win_takes_priority(self):
        self.assertEqual(decide(True, cohort(), cohort()), 'all')

    def test_replicated_selection_beats_duration_if_primary_fp_goal_met(self):
        self.assertEqual(decide(False, cohort(), cohort()), 'bySound')
        self.assertEqual(decide(False, cohort(), cohort(by_sound_fp=4)), 'bySound')
        self.assertEqual(decide(False, cohort(by_sound_fp=4), cohort()), 'keepUnder10Local')

    def test_both_cohorts_must_win_without_rounding(self):
        self.assertEqual(decide(False, cohort(by_sound_tp=10), cohort()), 'keepUnder10Local')
        self.assertEqual(decide(False, cohort(), cohort(by_sound_tp=10)), 'keepUnder10Local')
        self.assertEqual(decide(False, cohort(by_sound_tp=10), cohort(duration_tp=10)), 'local')
        self.assertEqual(decide(False, cohort(duration_tp=5), cohort(by_sound_tp=3)), 'local')

    def test_development_evidence(self):
        self.assertEqual(load_selection(REPORTS / 'selection.json'), ['drums', 'siren'])


if __name__ == '__main__':
    unittest.main()
