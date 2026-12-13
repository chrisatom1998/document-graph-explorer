"""The browser subset cannot silently change the reference task."""
import unittest

from catalog_upload_report import (BASE, check_evidence, check_inputs, group, other_suggestions,
                                   primary_rows, rank, run_counts, summarize_runs, upload_answers)


class UploadReport(unittest.TestCase):
    def test_time_change_compares_total_elapsed_seconds_and_preserves_abstentions(self):
        panels = [dict(name=name, clips=2) for name in ('p01', 'p02')]
        row = dict(clips=2, taggerWindows=3, tails=1, fullMix=1, fullMixWindows=2,
                   fusion=1, fusionWindows=3, emptyFusionWindows=1, jamendo=2)
        first = run_counts(dict(before=dict(row, seconds=60), after=dict(row, seconds=50)))
        second = run_counts(dict(before=dict(row, seconds=20), after=dict(row, seconds=30)))
        runs = dict(p01=first, p02=second)
        summary = summarize_runs(panels, runs)
        self.assertEqual(summary['relativeTimeChange'], 0)
        self.assertEqual(summary['emptyFusionWindows'], 2)
        with self.assertRaisesRegex(ValueError, 'windows'):
            run_counts(dict(before=row, after=dict(row, tails=0)))
        for change in (dict(seconds=dict(before=1, after=float('nan'))), dict(emptyFusionWindows=0)):
            with self.assertRaises(ValueError):
                summarize_runs(panels, dict(runs, p02=dict(second, **change)))

    def test_missing_coverage_and_mismatched_browser_builds(self):
        plan = dict(panels=[dict(name='p01')])
        builds = dict(before='1' * 64, after='2' * 64)
        pair = {k: dict(build=v) for k, v in builds.items()}
        graphs = dict(before='a' * 64, after='b' * 64, coverage='c' * 64)
        result = dict(builds=builds, graphs=dict(p01=graphs))
        check_evidence(plan, result, pair)
        with self.assertRaisesRegex(ValueError, 'builds'):
            check_evidence(plan, dict(result, builds=dict(builds, after='3' * 64)), pair)
        for row in ({}, None, dict(graphs, before=''), dict(graphs, coverage='x' * 64)):
            with self.assertRaisesRegex(ValueError, 'evidence'):
                check_evidence(plan, dict(result, graphs=dict(p01=row)), pair)

    def test_suggestions_are_counted_separately_and_match_aliases(self):
        data = dict(a=dict(tags=['source:harpsichord'], extras=['source:violin', 'role:pad']),
                    b=dict(tags=['source:violin / fiddle'], extras=[]))
        aliases = {'source:violin': 'source:violin / fiddle'}
        counts = other_suggestions(data, aliases, set(aliases.values()))
        self.assertEqual(counts, dict(clips=2, clipsWithExtras=1, extras=2, extrasOutsidePicker=1, mainOutsidePicker=1))
        data['b']['extras'] = ['source:violin'] * 7
        with self.assertRaisesRegex(ValueError, 'untested suggestions'):
            other_suggestions(data, aliases, set(aliases.values()))

    def test_projection_and_signal(self):
        metadata = dict(taggerPolicySha256=BASE['policy'], graphSha256='g', classifiers={
            k: BASE[k] for k in ('learned', 'shortClip')})
        pair = dict(metadata, manifest='set', build='b', clips=1)
        labels = dict(tags=['source:violin', 'source:violin / fiddle', 'source:other'], timbre=['character:airy'])
        bundle = dict(metadata, manifestSha256='set', buildSha256='b', labels={'one': labels})
        keys = {'source:violin / fiddle', 'character:airy'}
        args = bundle, pair, 'set', BASE, {'source:violin': 'source:violin / fiddle'}, keys, {'character:airy'}
        self.assertEqual(upload_answers(*args), {'one': keys})
        labels['timbre'] = ['source:violin / fiddle']
        with self.assertRaisesRegex(ValueError, 'timbre'):
            upload_answers(*args)
        bundle['graphSha256'] = 'stale'
        with self.assertRaisesRegex(ValueError, 'evidence'):
            upload_answers(*args)

    def test_missing_audio_and_unknown_pairs(self):
        row = dict(id='track', artist='source', dataset='notes', labels={'kick': 1}, seconds=1, split='test')
        uid = rank(row, 'id')
        clip = dict(id=uid, group=group(row), truth={'kick': 1, 'snare': None}, split='test', seconds=1,
                    provenance={'reference': 'notes track'}, sha256='song')
        bundles = [{'labels': {uid: dict(sha256='song')}} for _ in range(2)]
        args = [clip], [row], {'kick', 'snare'}, bundles
        check_inputs(*args)
        clip['truth']['snare'] = 0
        with self.assertRaisesRegex(ValueError, 'references'):
            check_inputs(*args)
        clip['truth']['snare'] = None
        bundles[1]['labels'][uid]['sha256'] = 'other'
        with self.assertRaisesRegex(ValueError, 'audio'):
            check_inputs(*args)
        bundles[0]['labels'].clear()
        with self.assertRaisesRegex(ValueError, 'Missing'):
            check_inputs(*args)

    def test_reference_cannot_be_reselected_after_subsampling(self):
        a = dict(key='cymbal', dataset='drum-hit', positives=2, negatives=4)
        b = dict(a, dataset='eval', positives=5)
        c = dict(key='kalimba', dataset='extra-test', positives=1, negatives=0)
        plan = {'cymbal': 'drum-hit', 'kalimba': 'extra-test'}
        self.assertEqual(primary_rows([a, b, c], plan), [a, c])
        for rows in ([a, b], [a, a, c], [dict(a, negatives=0), b, c], [a, b, dict(c, negatives=1)]):
            with self.assertRaisesRegex(ValueError, 'primary'):
                primary_rows(rows, plan)


if __name__ == '__main__':
    unittest.main()
