"""References are built from annotations alone. Unknown labels must stay unscored."""
import unittest

from catalog_references import canonical, coverage, fsd_extra, note_labels, overlap


class TestCatalogReferences(unittest.TestCase):
    def test_canonicalization_keeps_positive_alias_and_sparse_absence(self):
        aliases = {'trombone': 'source:horn', 'horn': 'source:horn', 'snare': 'effect:snare',
                   'clap': 'effect:clap'}
        self.assertEqual(canonical({'cat:trombone': 1, 'cat:horn': 'absent', 'cat:snare': 0}, aliases),
                         {'source:horn': 1, 'effect:snare': 0})
        for bad in ({'horn': 1}, {'cat:missing': 1}, {'cat:snare': -1}):
            with self.assertRaises(ValueError):
                canonical(bad, aliases)

    def test_unknown_sounds_are_not_silently_scored_against_a_model(self):
        classes = {'Cat', 'Run', 'Tick', 'Telephone', 'Thunderstorm', 'Rail_transport', 'Singing',
                   'Clapping', 'Gunshot_and_gunfire', 'Explosion', 'Music'}
        row = fsd_extra(classes, {'rain ambience'})
        self.assertEqual(row['cat:ambience'], 1)
        self.assertEqual(row['cat:door'], 0)
        for name in ('clock', 'footsteps', 'cat meow', 'applause', 'train', 'thunder', 'explosion',
                     'shaker', 'phone ring', 'male vocal', 'female vocal'):
            self.assertNotIn('cat:' + name, row)
        cls = {'Meow', 'Clock', 'Applause', 'Thunder', 'Boom', 'Ringtone', 'Train', 'Male_singing'}
        row = fsd_extra(classes | cls, set())
        self.assertEqual(row['cat:ambience'], 0)
        for name in ('clock', 'cat meow', 'applause', 'train', 'thunder', 'explosion', 'phone ring', 'male vocal'):
            self.assertEqual(row['cat:' + name], 1)

    def test_note_qualities_do_not_transfer_to_crops(self):
        metadata = {'x': dict(note_str='x', instrument_str='a', instrument_family_str='keyboard',
                              instrument_source_str='electronic', qualities_str=['bright', 'reverb'], qualities=[1, 1])}

        def label(d):
            return note_labels(dict(id=f'nsynth:{d}-x', artist='a', labels={}), d, metadata)

        whole, crop = label('test-note'), label('test-hit')
        self.assertEqual(whole['cat:electric piano'], 1)
        self.assertEqual(whole['cat:reverberant'], 1)
        self.assertEqual(whole['cat:bright'], 1)
        self.assertEqual(whole['cat:dark'], 0)
        self.assertNotIn('cat:filtered', whole)
        self.assertNotIn('cat:bright', crop)
        self.assertNotIn('cat:reverberant', crop)
        self.assertNotIn('cat:synth hit', crop)
        metadata['x']['instrument_source_str'] = 'synthetic'
        self.assertEqual(label('test-hit')['cat:synth hit'], 1)
        self.assertNotIn('cat:synth hit', label('test-note'))

    def test_measure_shared_instrument_and_pitch_even_when_note_ids_differ(self):
        def subset(k):
            return {str(k): dict(note=k, note_str=str(k), instrument=3, instrument_str='piano', pitch=56)}
        stats = overlap(subset(4), subset(7), [{'instrument': 'guitar'}])
        self.assertEqual(stats['sharedNotes'], 0)
        self.assertEqual(stats['sharedInstruments'], 1)
        self.assertEqual(stats['sharedInstrumentIds'], 1)
        self.assertEqual(stats['sharedInstrumentPitchPairs'], 1)
        self.assertEqual(stats['sharedWithSelectedTraining'], 0)
        with self.assertRaisesRegex(ValueError, 'Training'):
            overlap(subset(4), subset(7), [{'instrument': 'piano'}])
        with self.assertRaisesRegex(ValueError, 'share a note'):
            overlap(subset(4), subset(4))

    def test_coverage_excludes_unjudged_pairs(self):
        data = [dict(artist='a', localOnly=False, labels={'x': 1, 'y': 0}),
                dict(artist='a', localOnly=True, labels={'x': 0})]
        result = coverage(data)
        self.assertEqual(result['knownPairs'], 3)
        self.assertEqual(result['supported'], 1)
        self.assertEqual(result['groups'], 1)
        self.assertEqual(result['localOnly'], 1)
        self.assertEqual(result['byLabel']['y'], {'positive': 0, 'negative': 1})


if __name__ == '__main__':
    unittest.main()
