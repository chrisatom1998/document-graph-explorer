"""Offline CNVVE checks. No downloads or audio model required."""
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

import numpy as np

import cnvve_data as cn


def example_release():
    name = 'hush_01234567_example_0.wav'
    entry = dict(id=7, filename=name, directoryLabel='hush', filesize=5678, contentType='audio/vnd.wave',
                 checksum={'type': 'MD5', 'value': 'a' * 32})
    file = dict(label=name, directoryLabel='hush', datasetVersionId=4396, restricted=False, dataFile=entry)
    fields = [dict(typeName='author', value=[{'authorName': {'value': n}} for n in cn.AUTHORS]),
              dict(typeName='title', value=cn.TITLE)]
    version = dict(versionState='RELEASED', versionNumber=1, versionMinorNumber=0, id=4396, files=[file],
                   license={'name': 'CC BY 4.0', 'uri': cn.LICENCE.rstrip('/')},
                   metadataBlocks={'citation': {'fields': fields}})
    revision = cn.sha(json.dumps([(name, 7, 'a' * 32)], separators=(',', ':')).encode())
    return {'data': dict(persistentUrl=cn.SOURCE, latestVersion=version)}, revision


class TestCnvveData(unittest.TestCase):
    def test_only_the_licensed_unrestricted_clean_version(self):
        record, revision = example_release()
        v = record['data']['latestVersion']
        f = v['files'][0]
        with patch.multiple(cn, COUNTS={'hush': 1}, REVISION=revision):
            self.assertEqual(list(cn.entries(record)), ['hush/' + f['label']])
            for obj, changes in [(v, {'versionMinorNumber': 1}), (v['license'], {'name': 'CC BY-NC 4.0'}),
                                 (f, {'restricted': True}), (f, {'label': '../elsewhere.wav'}),
                                 (f['dataFile'], {'id': 8}), (v, {'files': [f, f]})]:
                with patch.dict(obj, changes), self.assertRaises(ValueError):
                    cn.entries(record)

    def test_split_depends_on_the_code_alone_and_never_on_file_order(self):
        codes = [f'{i:08x}' for i in range(48)]
        groups = cn.partition(codes)
        self.assertEqual(groups, cn.partition(reversed(codes * 4)))
        self.assertEqual(Counter(groups.values()), dict(train=32, calibration=8, validation=8))
        with self.assertRaisesRegex(ValueError, 'group count'):
            cn.partition(codes[:-1])

    def test_humming_and_hushing_are_distinct_with_ambiguous_negatives_omitted(self):
        self.assertEqual(cn.labels('hush'), {'cat:vocal shush': 1, 'cat:vocal hum': 0})
        self.assertEqual(cn.labels('continuous'), {'cat:vocal shush': 0, 'cat:vocal hum': 1})
        for kind in ('confirm', 'decline'):
            self.assertEqual(cn.labels(kind), {'cat:vocal shush': 0})
        for kind in ('ahem', 'psst'):
            self.assertEqual(cn.labels(kind), {'cat:vocal shush': 0, 'cat:vocal hum': 0})
        with self.assertRaises(ValueError):
            cn.labels('unknown')

    def test_repeated_audio_and_cross_split_code_are_invalid(self):
        def row(n):
            return dict(sourceId=n, id=str(n), artist='group', category='psst', labels=cn.labels('psst'),
                        split='train', sha256=str(n), pcmSha256=str(n))
        a, b = row(1), row(2)
        cn.check_rows([a, b])
        for changes in [dict(sha256=a['sha256']), dict(pcmSha256=a['pcmSha256']),
                        dict(split='validation'), dict(labels=cn.labels('hush'))]:
            with self.assertRaises(ValueError):
                cn.check_rows([a, dict(b, **changes)])

    def test_original_wav_integrity_and_audibility(self):
        raw = b'placeholder'
        entry = dict(filesize=len(raw), checksum={'value': hashlib.md5(raw, usedforsecurity=False).hexdigest()})
        stream = MagicMock(format='WAV', subtype='FLOAT', samplerate=cn.RATE, channels=1)
        stream.__enter__.return_value = stream
        stream.__len__.return_value = 3200
        samples = np.full(3200, .25, dtype='<f4')
        stream.read.return_value = samples
        with patch.dict(sys.modules, {'soundfile': SimpleNamespace(SoundFile=lambda _: stream)}):
            item = cn.describe(raw, entry)
            self.assertEqual(item['seconds'], .2)
            self.assertEqual(item['pcmSha256'], cn.sha(samples.tobytes()))
            with self.assertRaisesRegex(ValueError, 'checksum'):
                cn.describe(raw[::-1], entry)
            for value in (0, np.nan):
                stream.read.return_value = np.full(3200, value, dtype='<f4')
                with self.assertRaisesRegex(ValueError, 'silent'):
                    cn.describe(raw, entry)

    def test_all_manifests_keep_splits_and_encoder_identity(self):
        rows = [dict(id=f'cnvve:{i}', category='hush', artist=f'g{i}', split=key, frames=3200, seconds=.2)
                for i, key in enumerate(cn.SPLITS)]
        with patch.object(cn, 'RECORDS', cn.digest(rows)), patch.object(cn, 'encoder', return_value={'id': 'test'}):
            products = cn.outputs(Path('example'), rows)
            self.assertEqual(len(products['manifest.json']['clips']), 3)
            for row in rows:
                output = products[row['split'] + '.json']
                self.assertEqual(output['items'], [row])
                self.assertEqual(output['encoder'], {'id': 'test'})
            with self.assertRaisesRegex(ValueError, 'audio or split'):
                cn.outputs(Path('example'), rows[:-1])
