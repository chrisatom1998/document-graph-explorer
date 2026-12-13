"""Offline tests for the matched lead-line recordings."""
import unittest
from unittest.mock import patch

import catalog_melodies as melodies
import catalog_orchestra as orchestra
from test_catalog_orchestra import archive_bytes


class TestMelodies(unittest.TestCase):
    def test_pure_references_do_not_imply_an_ensemble(self):
        for kind in (melodies.VIOLIN, melodies.SAX):
            labels = melodies.labels(kind)
            self.assertEqual(len(labels), 2)
            self.assertEqual(sum(labels.values()), 1)
            self.assertEqual(labels['cat:' + kind], 1)
        with self.assertRaisesRegex(ValueError, 'Unsupported'):
            melodies.labels('strings')

    def test_one_part_per_piece_original_mix_only(self):
        raw = archive_bytes()
        tail = raw[1000:]
        with patch.multiple(orchestra, ZIP_SIZE=len(raw), TAIL_SHA=orchestra.sha(tail)):
            rows = list(orchestra.wind_plan(tail, {'01_tp': 'trumpet'}))
            self.assertEqual(len(rows), 10)
            self.assertTrue(all(row['path'].endswith('/tracks/01_tp.wav') for row in rows))
            with self.assertRaisesRegex(ValueError, 'Missing matched'):
                list(orchestra.wind_plan(tail, {'unknown': 'unavailable'}))

    def test_exact_takes_and_licence(self):
        names = {f'{i:02d}_normal_LR.wav': str(i) for i in range(1, 10)}
        record = dict(doi='10.5281/zenodo.5765676', metadata={'license': {'id': 'cc-by-4.0'}},
                      files=[dict(key=k, checksum='md5:' + v) for k, v in names.items()])
        record['files'].append(dict(key='01_deadpan_LR.wav', checksum='md5:22'))
        with patch.object(melodies, 'TRACKS', melodies.digest(names)):
            self.assertEqual(melodies.violin_files(record), names)
            record['files'][0]['key'] = '01_normal_2.wav'
            with self.assertRaisesRegex(ValueError, 'performances'):
                melodies.violin_files(record)
            record['metadata']['license']['id'] = 'cc-by-nc-4.0'
            with self.assertRaisesRegex(ValueError, 'licence'):
                melodies.violin_files(record)
