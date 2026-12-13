"""Decision checks for the two supplemental one-shot experiments."""
from copy import deepcopy
import unittest

import numpy as np

from catalog_listen import load
from catalog_score import ARCHIVE
from cymbal_trial import (ANSWERS as HAT_ANSWERS, PANELS, TASK as HAT_TASK, VETO, select, summarize, veto,
                          weights)
from release_replay import verify
from water_direct import DIRECT_PROMPT, TASKS
from water_trial import (DIRECT_ANSWERS, TRIAL, WATER, check, direct_checks, picked)

REPORT = ARCHIVE.parent / 'short-clips'


def row(group='VCSL', target=0, scores=(.2, .6, .3), release=True):
    return dict(group=group, target=target, scores=scores, release=release)


class HatTrial(unittest.TestCase):
    def test_both_scores_required(self):
        self.assertTrue(veto([.25, .5, .09], 'simple', None))
        for scores in ([.5, .5, 1], [.3, .49, 1], [.3, .7, .089], [.2, .9], [.2, .5, float('nan')]):
            self.assertFalse(veto(scores, 'simple', None))
        self.assertFalse(veto([.25, .5, .09], None, None))

    def test_selection_requires_independent_projects_and_no_known_or_unknown_loss(self):
        model = dict(weights=[0, 0, 0], bias=-20)
        self.assertIsNone(select([], [row(), row()], model)[0])
        self.assertIsNone(select([], [row('x'), row('y')], model)[0])
        good = [row(), row('x')]
        self.assertEqual(select([], good, model)[0], 'simple')
        for target in [1, None]:
            self.assertIsNone(select([row(target=target)], good, model)[0])
            self.assertIsNone(select([], [*good, row(target=target)], model)[0])

    def test_weighted_fit_respects_class_and_creator(self):
        w = weights(['a', 'a', 'b', 'a'], np.array([0, 0, 0, 1]))
        self.assertAlmostEqual(w.mean(), 1)
        self.assertAlmostEqual(w[:3].sum(), w[3])
        self.assertAlmostEqual(w[2] / w[0], np.sqrt(2))

    def test_veto_cannot_add_hits(self):
        rows = [row(target=1), row(target=1, release=False), row(), row(scores=(.3, .2, .1))]
        table = summarize(rows, 'release', 'simple')
        self.assertEqual([table[k] for k in ('tp', 'fp', 'fn', 'tn')], [0, 1, 2, 1])

    def test_active_replay(self):
        replay = verify(REPORT.parent, REPORT.parents[3])
        self.assertEqual(len(replay['cohorts']), 34)
        self.assertEqual(sum(row['recordings'] for row in replay['cohorts'].values()), 9348)

    def test_archived_results(self):
        report = load(REPORT / 'hi-hat.json')
        self.assertEqual(report['manifests'], PANELS)
        self.assertEqual(report['task'], HAT_TASK)
        self.assertEqual(report['answers'], HAT_ANSWERS)
        self.assertTrue(all(report['checks'].values()))
        self.assertEqual(report['selected'], 'simple')
        self.assertEqual(report['runtime']['policy'], VETO)
        for k, n in [('test', 156), ('prior', 528)]:
            self.assertEqual(report['runtime'][k]['clips'], n)
        for panel in [report['test'], *report['kits'].values(), *report['previous'].values()]:
            self.assertGreaterEqual(panel['trial']['f1'], panel['release']['f1'])
            for score in panel.values():
                a, b, c = [score[k] for k in ('tp', 'fp', 'fn')]
                self.assertAlmostEqual(score['f1'], (2 * a) / (2 * a + b + c))
        old, trial = report['test']['release'], report['test']['trial']
        self.assertLessEqual(trial['fp'], .75 * old['fp'])
        self.assertGreaterEqual(trial['recall'], old['recall'] - .05)
        self.assertFalse(any(report['lost'].values()))


class WaterTrial(unittest.TestCase):
    def setUp(self):
        self.report = load(REPORT / 'water.json')
        self.study = self.report['directStudy']

    def test_duration_and_label_boundaries(self):
        for length in [.01, 2.25]:
            self.assertEqual(picked({'a'}, {WATER, 'b', 'source:drums'}, length), {'a', WATER, 'source:drums'})
            self.assertEqual(picked({WATER, 'effect:siren'}, set(), length), set())
        for length in [2.25001, 10., 0, -1, float('nan')]:
            self.assertEqual(picked({'a'}, {WATER}, length), {'a'})
            self.assertEqual(picked({WATER}, set(), length), {WATER})

    def test_separate_protocols(self):
        study, report = self.study, self.report
        self.assertEqual(study['prompt'], DIRECT_PROMPT)
        self.assertEqual(study['tasks'], TASKS)
        self.assertEqual(study['answers'], DIRECT_ANSWERS)
        self.assertEqual(report['trial'], TRIAL['policy'])
        self.assertEqual(report['checks'], check(report['control'], report['cohorts']))
        self.assertFalse(report['checks']['freshRecall'])
        self.assertFalse(report['checks']['newMatches'])
        self.assertEqual(study['checks'], direct_checks(report['control'], report['cohorts'], study['negative']))
        self.assertTrue(all(study['checks'].values()))

    def test_must_recover_on_validation_and_avoid_false_positives(self):
        cohorts, control = deepcopy(self.report['cohorts']), self.report['control']
        negative = self.study['negative']
        negative['drum-hit']['water'] = 3
        self.assertFalse(direct_checks(control, cohorts, negative)['controls'])
        cohorts['short-test']['expanded']['shortWater']['directWater'] = dict(tp=0, fp=0, fn=10, f1=0)
        result = direct_checks(control, cohorts, negative)
        self.assertFalse(result['otherRates'])
        self.assertFalse(result['validationHigher'])


if __name__ == '__main__':
    unittest.main()
