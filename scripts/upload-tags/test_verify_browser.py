"""Public browser reports must refer to the same production import."""
from copy import deepcopy
import unittest

from verify_browser import (BASE, CONTROL, FIRST, PANELS, POLICY, SHARED, arithmetic, assisted,
                            compare_first, matched, paired, rejected_controls)

COUNTS = dict(tp=3, fp=1, fn=2, precision=.75, recall=.6, f1=2 / 3, macroF1=.5)


class BrowserAudit(unittest.TestCase):
    def test_excluded_timing_still_records_the_warmup_failure(self):
        run = dict(build='b', manifest=CONTROL, taggerPolicySha256='p', all=dict(overall=COUNTS))
        trial = dict(COUNTS, build='b', manifest=CONTROL, policy='p', complete=54,
                     graph='a' * 64, seconds=1, failed=[], requestCount=200)
        earlier = dict(before=trial, after=dict(trial, seconds=2, failed=[dict(kind='warm', ms=21)]),
                       relativeTimeChange=1)
        repeat = dict(before=run, after=run)
        rejected_controls(earlier, repeat)
        for failure in ([], [dict(kind='inference', ms=21)], [dict(kind='warm', ms=2001)]):
            with self.assertRaisesRegex(ValueError, 'warm-up'):
                rejected_controls(dict(earlier, after=dict(earlier['after'], failed=failure)), repeat)

    def test_archived_pair_requires_the_same_baseline_and_finite_timings(self):
        def arm(model, duration):
            scores = dict(COUNTS, tn=1578, unknown=0)
            tier = dict(overall=scores, oneShots=dict(scores, clips=36))
            shared = dict.fromkeys(SHARED, 'a' * 64)
            return dict(shared, build='b' * 64, graphSha256='c' * 64, policy='test',
                        classifiers=dict(fullMix='mix', prompts='p', learned=model['learned'],
                                         shortClip=model['shortClip']),
                        seconds=duration, manifest=PANELS['mixed'], clips=36,
                        taggerPolicySha256=model['policy'], all=tier, likely=tier)

        first = dict(before=arm(BASE, 10), after=arm(FIRST, 9), relativeTimeChange=-.1)
        latest = dict(before=arm(BASE, 11), after=arm(POLICY, 11), relativeTimeChange=0)
        paired(latest, 'mixed')
        compare_first(first, latest, 'mixed')
        with self.assertRaisesRegex(ValueError, 'baseline'):
            compare_first(dict(first, before=dict(first['before'], build='d' * 64)), latest, 'mixed')
        with self.assertRaisesRegex(ValueError, 'classifier'):
            compare_first(latest, latest, 'mixed')
        with self.assertRaisesRegex(ValueError, 'classifier'):
            paired(dict(latest, before=arm(BASE, float('inf')), relativeTimeChange=-1), 'mixed')
        with self.assertRaisesRegex(ValueError, 'relativeTimeChange'):
            paired(dict(latest, relativeTimeChange=.2), 'mixed')

    def test_counts_and_metrics_cannot_drift(self):
        arithmetic(COUNTS)
        for field in ('tp', 'fp', 'fn', 'precision', 'recall', 'f1'):
            with self.assertRaisesRegex(ValueError, 'Incorrect'):
                arithmetic(dict(COUNTS, **{field: 0}))
        with self.assertRaisesRegex(ValueError, 'macroF1'):
            matched(COUNTS, dict(COUNTS, macroF1=.7))

    def test_reviewed_runs_share_local_counts_and_graph(self):
        evidence = dict(graphSha256='graph', classifiers={'learned': 'a'}, taggerPolicySha256='policy')
        pair = dict(evidence, manifest='m', build='v', policy='p', all={'overall': COUNTS})
        result = dict(evidence, cohort='mixed', manifestSha256='m', buildSha256='v', displayPolicy='p',
                      model='openai/gpt-6.3-astra', source='agents',
                      changes=dict(truePositivesAdded=1, truePositivesRemoved=1,
                                   falsePositivesAdded=0, falsePositivesRemoved=0),
                      parts={'all': dict(local=COUNTS, assisted=COUNTS)})
        assisted('mixed', result, pair)
        with self.assertRaisesRegex(ValueError, 'different runs'):
            assisted('mixed', dict(result, graphSha256='other'), pair)
        with self.assertRaisesRegex(ValueError, 'reviewed count'):
            modified = deepcopy(result)
            modified['changes']['truePositivesAdded'] = 3
            assisted('mixed', modified, pair)


if __name__ == '__main__':
    unittest.main()
