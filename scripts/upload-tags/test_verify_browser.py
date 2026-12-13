"""Public browser reports must refer to the same production import."""
from copy import deepcopy
import unittest

from verify_browser import assisted, arithmetic, matched

COUNTS = dict(tp=3, fp=1, fn=2, precision=.75, recall=.6, f1=2 / 3, macroF1=.5)


class BrowserAudit(unittest.TestCase):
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
