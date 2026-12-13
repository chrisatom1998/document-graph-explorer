"""Offline contracts for the acoustic note, bowl and alert comparisons."""
from collections import Counter
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import catalog_keys as keys


def examples():
    return [dict(entry, seconds=1., sourceSeconds=1., cropped=False, pcmSha256='pcm' + str(i),
                 sha256='encoded' + str(i), sourceSha256='raw' + str(i)) for i, entry in enumerate(keys.plan())]


class TestCatalogKeys(unittest.TestCase):
    def test_nominal_pitch_matches_across_octave_conventions(self):
        plan = keys.plan()
        self.assertEqual(keys.digest(plan), keys.PLAN)
        pitched = [r for r in plan if r['midi'] is not None]
        self.assertEqual(len(pitched), 20)
        self.assertEqual(pitched[0]['path'], 'jSteelDrum-flac-sfz/SteelDrum_060__C4_3.flac')
        self.assertEqual(pitched[1]['path'], 'samples/C3.wav')
        self.assertEqual(pitched[-1]['path'], 'samples/A4.wav')
        self.assertEqual({r['midi'] for r in pitched}, {60, 62, 64, 67, 69, 72, 74, 76, 79, 81})
        for steel, kalimba in zip(pitched[::2], pitched[1::2]):
            self.assertEqual(steel['midi'], kalimba['midi'])
            self.assertNotEqual(steel['artist'], kalimba['artist'])
            self.assertEqual(steel['labels'], {'cat:steel drum': 1, 'cat:kalimba': 0})
            self.assertEqual(kalimba['labels'], {'cat:steel drum': 0, 'cat:kalimba': 1})

    def test_only_related_physical_sounds_are_negative(self):
        rows = examples()
        self.assertEqual(sorted(Counter(r['artist'] for r in rows).values()), [10, 10, 15])
        self.assertEqual(keys.labels('gong'), {'cat:singing bowl': 0, 'cat:gong': 1})
        self.assertEqual(keys.labels('buzzer'), {'cat:air horn': 0})
        self.assertEqual(keys.labels('air horn'), {'cat:air horn': 1})
        with self.assertRaises(ValueError):
            keys.labels('vehicle horn')
        coverage = keys.coverage(rows)
        self.assertEqual(coverage['byLabel']['singing bowl'], {'positives': 5, 'negatives': 4})
        self.assertEqual(coverage['byLabel']['air horn'], {'positives': 2, 'negatives': 4})
        self.assertEqual(set(keys.manifest(rows)['items'][0]),
                         {'id', 'artist', 'labels', 'seconds', 'cropped', 'sha256', 'pcmSha256'})

    def test_credit_rejects_changed_creator_rights_or_recording(self):
        entry = next(r for r in keys.plan() if r['library'] == 'air horn')
        page = """CC0 (public domain)<a>Joseph SARDIN</a><br><strong>Sound number</strong>
            <meta name='description' content="Three short shots of a gas fog horn.">
            <strong>Length</strong>: 00:04<br>{"contentUrl":"https://bigsoundbank.com/UPLOAD/bwf-en/1048.wav"}"""
        self.assertEqual(keys.credit(entry, page)['listedSeconds'], 4)
        for old in ['CC0', 'SARDIN', 'gas fog horn', '1048', '00:04']:
            with self.subTest(old=old), self.assertRaises(ValueError):
                keys.credit(entry, page.replace(old, 'different'))

    def test_no_reused_audio_or_unmarked_cuts(self):
        rows = examples()
        allowed = {tag for row in rows for tag in row['labels']}
        keys.check(rows, set(), allowed)
        with self.assertRaisesRegex(ValueError, 'another set'):
            keys.check(rows, {'pcm1'}, allowed)
        for field in ('id', 'url', 'sourceSha256', 'pcmSha256'):
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'Repeated'):
                keys.check([dict(rows[0], **{field: rows[1][field]}), *rows[1:]], set(), allowed)
        for changes in [dict(cropped=True), dict(labels={}), dict(seconds=.5), dict(sourceSeconds=31.),
                        dict(labels={'cat:steel drum': True, 'cat:kalimba': 0})]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                keys.check([dict(rows[0], **changes), *rows[1:]], set(), allowed)
        bowl = next(r for r in rows if r['library'] == 'singing bowl')
        bowl.update(seconds=30., sourceSeconds=43.9, cropped=True)
        keys.check(rows, set(), allowed)
        bowl['cropped'] = False
        with self.assertRaisesRegex(ValueError, 'excerpt'):
            keys.check(rows, set(), allowed)

    def test_check_pins_before_decoding_and_never_fetch_offline(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(keys, 'fetch', return_value=b'changed') as fetch, \
                patch.object(keys, 'encode') as decode:
            work = Path(temp)
            folder = work / 'catalog-keys'
            folder.mkdir()
            with self.assertRaisesRegex(ValueError, 'licence'):
                keys.notices(folder, keys.plan())
            with self.assertRaisesRegex(ValueError, 'originals'):
                keys.collect(folder, keys.plan(), {})
            decode.assert_not_called()
            fetch.reset_mock()
            keys.write(folder / 'provenance.json', dict(sources={}, items=examples()))
            with self.assertRaisesRegex(ValueError, 'Changed sources'):
                keys.prepare(work)
            fetch.assert_not_called()


if __name__ == '__main__':
    unittest.main()
