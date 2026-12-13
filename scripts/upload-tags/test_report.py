"""Paired and mode-specific tables must refer to the same inputs."""
import json
import tempfile
import unittest
from pathlib import Path

from compare import PARTS
from report import MODES, compile_runs
from test_compare import sample


class ReportTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.sets, self.runs = ['eval'], ['before', 'phase4', 'phase5']
        (self.work / 'eval').mkdir()
        for run in self.runs:
            for mode, (scan, reliable, names) in MODES.items():
                r = sample()
                r.update(mode=scan, reliableOnly=reliable, withNames=names,
                         clapAudio=['file'], set='eval-files', unscoredClips=[],
                         policyFiles={'policy': run}, learnedRevision='test', shortClipRevision='test',
                         taggerRevision='test', groupCounts=[r['current']['source:one']['all']],
                         durations={part: 10 if part == 'medium' else 0 for part in PARTS[1:]})
                suffix = '' if mode == 'full' else '-' + mode
                (self.work / 'eval' / (run + suffix + '.json')).write_text(json.dumps(r))

    def alter(self, name, **updates):
        p = self.work / 'eval' / (name + '.json')
        data = json.loads(p.read_text())
        p.write_text(json.dumps(dict(data, **updates)))

    def tables(self):
        return compile_runs(self.work, self.work / 'tables', self.sets, self.runs)

    def test_keeps_modes_separate(self):
        self.assertEqual(len(self.tables()), len(MODES) * len(self.runs))
        doc = json.loads((self.work / 'tables/protocol.json').read_text())
        self.assertEqual([c['mode'] for c in doc['comparisons']], list(MODES))
        first = doc['comparisons'][0]
        self.assertEqual(first['intervals'], {'phase4': None, 'phase5': None})
        self.assertEqual(first['versusPrevious'], {'phase5': None})

    def test_rejects_stale_policy(self):
        self.alter('phase5-fast', policyFiles={'policy': 'phase4'})
        with self.assertRaisesRegex(ValueError, 'Inconsistent model'):
            self.tables()

    def test_rejects_mismatched_groups(self):
        self.alter('phase4', groupCounts=[])
        with self.assertRaisesRegex(ValueError, 'Group counts'):
            self.tables()

    def test_rejects_mismatched_modes(self):
        for run in self.runs:
            self.alter(run + '-with-names', inputIdentity='other-clips')
        with self.assertRaisesRegex(ValueError, 'across modes'):
            self.tables()

    def test_titles_are_bound_within_mode(self):
        for run in self.runs:
            self.alter(run + '-with-names', annotationIdentity='same labels and titles')
        self.tables()
        self.alter('phase5-with-names', annotationIdentity='changed titles')
        with self.assertRaisesRegex(ValueError, 'annotationIdentity'):
            self.tables()

    def test_audio_only_modes_require_identical_annotations(self):
        for run in self.runs:
            self.alter(run + '-fast', annotationIdentity='different labels')
        with self.assertRaisesRegex(ValueError, 'across modes'):
            self.tables()

    def test_rejects_wrong_bucket(self):
        self.alter('phase4', durations={part: 10 if part == 'songs' else 0 for part in PARTS[1:]})
        with self.assertRaisesRegex(ValueError, 'Invalid counts'):
            self.tables()


if __name__ == '__main__':
    unittest.main()
