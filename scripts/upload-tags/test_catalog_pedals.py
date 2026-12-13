"""Offline contracts for paired effect demonstrations. No recordings or model calls."""
from collections import Counter
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import numpy as np

import catalog_pedals as pedals


class TestPedals(unittest.TestCase):
    def test_counts_and_shared_control(self):
        entries = pedals.plan()
        self.assertEqual(pedals.digest(entries), pedals.PLAN)
        self.assertEqual(len(entries), len({r['id'] for r in entries}))
        self.assertEqual(sorted(Counter(r['artist'] for r in entries).values()), [2, 2, 3, 12])
        common = [r for r in entries if r['sharedWith']]
        self.assertEqual(len(common), 1)
        self.assertEqual(common[0]['sharedWith'], [pedals.ROOM])
        self.assertEqual(common[0]['labels'], {'cat:dry': 1, 'cat:reverberant': 0, 'cat:chorused': 0})
        for name, pairs in [('chorused', 5), ('flanged', 4), ('dry', 1), ('reverberant', 1)]:
            key = 'cat:' + name
            self.assertEqual(Counter(e['labels'][key] for e in entries if key in e['labels']),
                             {0: pairs, 1: pairs})

    def test_alignment_needs_a_related_but_different_passage(self):
        a = np.array([.4, .1, -.4, -.1])
        b = np.array([.2, .3, -.2, -.3])
        rows = [dict(start=0, stop=4), dict(start=4, stop=8)]
        chunks = pedals.excerpts(np.r_[a, b], rows, True)
        np.testing.assert_array_equal(chunks[0], a)
        np.testing.assert_array_equal(chunks[1], b)
        for invalid in (a, -b, np.zeros(4)):
            with self.assertRaises(ValueError):
                pedals.excerpts(np.r_[a, invalid], rows, True)
        for start in (3, 5):
            with self.assertRaises(ValueError):
                pedals.excerpts(np.r_[a, b], [rows[0], dict(start=start, stop=8)], True)

    def test_pause_checks_exclude_audible_transitions(self):
        y = np.zeros(5000)
        y[1500:3500] = .2
        self.assertEqual(len(pedals.excerpts(y, [dict(start=100, stop=4900)], False)[0]), 4800)
        with self.assertRaisesRegex(ValueError, 'separation'):
            pedals.excerpts(y, [dict(start=100, stop=3400)], False)
        with self.assertRaisesRegex(ValueError, 'excerpt'):
            pedals.excerpts(y, [dict(start=100, stop=5001)], False)

    def test_metadata_checks_licence_origin_and_author(self):
        terms = 'CC BY-SA 3.0'
        values = dict(Artist='<a>Sky99</a>', Credit='Own work', LicenseShortName=terms,
                      LicenseUrl=pedals.LICENCES[terms], ImageDescription='without effects, then with chorus')
        info = dict(size=10, url='https://upload.wikimedia.org/wikipedia/commons/1/1d/Demo_chorus.ogg',
                    descriptionurl='https://commons.wikimedia.org/wiki/File:Demo_chorus.ogg', sha1='a' * 40,
                    duration=17.93, extmetadata={k: dict(value=v) for k, v in values.items()})
        page = dict(title='File:' + pedals.CHORUS, imageinfo=[info])
        self.assertEqual(pedals.notice(page)['author'], 'Sky99')
        for field in ('Artist', 'Credit', 'LicenseShortName', 'LicenseUrl'):
            with patch.dict(info['extmetadata'][field], value='changed'), self.assertRaisesRegex(ValueError, 'licence'):
                pedals.notice(page)
        with patch.dict(info, url='https://invalid.example/demo.ogg'), self.assertRaisesRegex(ValueError, 'original'):
            pedals.notice(page)

    def test_offline_and_rate_limits(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(pedals, 'urlopen') as get:
            path = Path(tmp) / 'original'
            with self.assertRaisesRegex(ValueError, 'offline'):
                pedals.read(path, pedals.API, 12, False)
            get.assert_not_called()
            get.side_effect = HTTPError(pedals.API, 429, 'Rate limited', {'Retry-After': '600'}, None)
            with self.assertRaises(HTTPError):
                pedals.read(path, pedals.API, 12, True)
            get.assert_called_once()
            self.assertFalse(path.exists())
