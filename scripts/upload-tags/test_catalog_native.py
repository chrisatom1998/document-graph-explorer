"""Exact recognition keys never receive credit from a related DJ term."""
import unittest

from catalog_native import FSD_NAMES, add_names, check_names, name_report, rank, separate_names
from catalog_score import ARCHIVE, load


class NativeNames(unittest.TestCase):
    def setUp(self):
        self.inventory = load(ARCHIVE / 'inventory.json')
        self.names = separate_names(self.inventory)
        self.sizes = dict(eval=2, transfer=1)
        self.totals = dict.fromkeys(['before', 'after'], dict(clips=3, mainOutsidePicker=1, extrasOutsidePicker=1))

    def test_only_exact_main_names_match_and_only_on_official_classes(self):
        first, second = dict(id='fsd50k-eval:1'), dict(id='fsd50k-eval:2')
        panel = dict(dataset='eval', rows=[first, second])
        a, b = [rank(row, 'id') for row in panel['rows']]
        before = dict(labels={a: dict(tags=['effect:kick'], extras=['source:bass drum']),
                              b: dict(tags=['source:bass drum'], extras=[])})
        after = dict(labels={a: dict(tags=['source:bass drum'], extras=[]),
                             b: dict(tags=[], extras=['vocal:singing'])})
        add_names(self.names, panel, [before, after], {'1': {'Bass_drum'}, '2': {'Singing'}})
        entry = self.names['source:bass drum']
        self.assertEqual(entry['before'], dict(main=1, extra=1))
        self.assertEqual(entry['references']['eval']['before'], dict(tp=0, fp=1))
        self.assertEqual(entry['references']['eval']['after'], dict(tp=1, fp=0))
        self.assertEqual(self.names['vocal:singing']['references']['eval']['after']['tp'], 0)
        check_names(self.names, self.inventory, self.sizes, self.totals)
        self.assertIn('source:bass drum | Primary | 1 | 0 / 1 | 1 / 0', name_report(self.names, self.sizes))
        entry['references']['eval']['after']['tp'] = 2
        with self.assertRaisesRegex(ValueError, 'name references'):
            check_names(self.names, self.inventory, self.sizes, self.totals)

    def test_exact_chime_and_shared_mallet_reference_remain_separate(self):
        row = dict(id='fsd50k-eval:1')

        def predictions(*keys):
            return dict(labels={rank(row, 'id'): dict(tags=keys, extras=[])})

        files = [predictions('source:mallet_percussion', 'source:bell'),
                 predictions('source:mallet percussion', 'source:chime')]
        add_names(self.names, dict(dataset='eval', rows=[row]), files, {'1': {'Chime', 'Mallet_percussion'}})
        for key, hits in [('source:chime', [0, 1]), ('source:mallet percussion', [0, 1]),
                          ('source:mallet_percussion', [1, 0])]:
            refs = self.names[key]['references']['eval']
            self.assertEqual(refs['positive'], 1)
            self.assertEqual([refs[a]['tp'] for a in ('before', 'after')], hits)
        self.assertEqual(len(FSD_NAMES), 16)
        self.assertEqual(len(set(FSD_NAMES.values())), 15)

    def test_other_datasets_count_appearances_without_fsd_labels(self):
        row = dict(id='not-fsd')
        file = dict(labels={rank(row, 'id'): dict(tags=['source:drum'], extras=[])})
        add_names(self.names, dict(dataset='test-hit', rows=[row]), [file, file], {})
        self.assertEqual(self.names['source:drum']['after']['main'], 1)
        self.assertEqual(self.names['source:drum']['references']['eval']['positive'], 0)
        self.assertEqual({k for k, r in self.names.items() if r['references']}, FSD_NAMES.keys())
        check_names(self.names, self.inventory, self.sizes, self.totals)
        with self.assertRaisesRegex(ValueError, 'FSD50K'):
            add_names(self.names, dict(dataset='eval', rows=[row]), [file, file], {})
        self.names['source:bass']['before']['main'] = 1
        with self.assertRaisesRegex(ValueError, 'outside-picker'):
            check_names(self.names, self.inventory, self.sizes, self.totals)
        self.names.pop('source:bass')
        with self.assertRaisesRegex(ValueError, 'Missing'):
            check_names(self.names, self.inventory, self.sizes, self.totals)
