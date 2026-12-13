"""Offline tests using invented in-memory archives, recordings and metadata."""
from collections import Counter, defaultdict
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile

import catalog_orchestra as orchestra


def archive_bytes(n=10):
    stream = io.BytesIO()
    with ZipFile(stream, 'w', ZIP_DEFLATED) as archive:
        for piece in range(n):
            for voice in [*orchestra.INSTRUMENTS, '01_tp']:
                for folder in ('tracks', 'tracks_normalized'):
                    key = f'example/piece-{piece}/{folder}/{voice}.wav'
                    archive.writestr(key, key.encode())
    return stream.getvalue()


def example(n, library='winds', kind='oboe'):
    return dict(id=f'orchestra:{n}', artist=library, library=library, kind=kind,
                labels=orchestra.labels(library, kind), seconds=30.0, sourceSeconds=35.0,
                cropped=True, sha256=f'a{n}', pcmSha256=f'p{n}', sourceSha256=f's{n}')


class TestOrchestra(unittest.TestCase):
    def test_range_selection_and_integrity(self):
        raw = archive_bytes()
        tail = raw[1000:]
        with patch.multiple(orchestra, ZIP_SIZE=len(raw), TAIL_SHA=orchestra.sha(tail)):
            rows = list(orchestra.wind_plan(tail))
            with self.assertRaisesRegex(ValueError, 'archive directory'):
                list(orchestra.wind_plan(tail[:-1]))
        self.assertEqual(Counter(r['kind'] for r in rows), {kind: 10 for kind in orchestra.INSTRUMENTS.values()})
        for row in rows:
            part = raw[row['start']:row['start'] + row['size']]
            self.assertIn('/tracks/', row['path'])
            self.assertEqual(orchestra.extract(part, row), row['path'].encode())
        with self.assertRaisesRegex(ValueError, 'range'):
            orchestra.extract(part[:-1], row)
        with self.assertRaisesRegex(ValueError, 'Wrong ZIP member'):
            orchestra.extract(part, dict(row, path='unexpected'))
        with self.assertRaisesRegex(ValueError, 'Corrupt ZIP member'):
            orchestra.extract(part, dict(row, crc=row['crc'] + 1))
        with self.assertRaisesRegex(ValueError, 'Corrupt ZIP member'):
            orchestra.extract(part, dict(row, expanded=3))

    def test_missing_piece_fails(self):
        raw = archive_bytes(9)
        with patch.multiple(orchestra, ZIP_SIZE=len(raw), TAIL_SHA=orchestra.sha(raw)):
            with self.assertRaisesRegex(ValueError, 'matched winds'):
                list(orchestra.wind_plan(raw))

    def test_download_bounds(self):
        with tempfile.TemporaryDirectory() as tmp, patch('subprocess.check_output') as run:
            target = Path(tmp) / 'part'
            run.return_value = b'abc'
            with self.assertRaisesRegex(ValueError, 'Incomplete'):
                orchestra.fetch(target, 'https://example.org/data', 4, 10)
            self.assertFalse(target.exists())
            run.return_value = b'abcd'
            self.assertEqual(orchestra.fetch(target, 'https://example.org/data', 4, 10), b'abcd')
            command = run.call_args.args[0]
            self.assertEqual(command[command.index('--range') + 1], '10-13')
            self.assertEqual(command[command.index('--max-filesize') + 1], '4')
            with self.assertRaisesRegex(ValueError, 'cached length'):
                orchestra.fetch(target, 'https://example.org/data', 3)
            with self.assertRaisesRegex(ValueError, 'cached length'):
                orchestra.fetch(target, 'https://example.org/data', 6, 10)
            self.assertEqual(run.call_count, 2)

    def test_unexpected_licence_stops_before_audio(self):
        raw = dict(metadata=dict(license=dict(id='cc-by-nc-4.0')), files=[])
        with patch.object(orchestra, 'fetch', return_value=json.dumps(raw).encode()) as fetch:
            with self.assertRaisesRegex(ValueError, 'licence'):
                orchestra.notices(Path('unused'))
            fetch.assert_called_once()

    def test_sample_matching_by_pitch_and_microphone(self):
        rows = list(orchestra.sample_plan())
        self.assertEqual(len({path for _, _, path in rows}), 60)
        pitches = defaultdict(set)
        drums = Counter()
        for group, kind, path in rows:
            if group == 'kit':
                self.assertTrue(path.startswith('Samples/mid/'))
                drums[kind] += 1
            else:
                pitch = Path(path).name.split('_')[0].lower()
                pitches[group, kind].add(pitch)
        self.assertEqual(drums, dict(roll=5, center=5, rimshot=5, tom=5))
        self.assertEqual(len(pitches), 5)
        self.assertEqual(len(pitches['cello', 'staccato']), 8)
        self.assertTrue(all(p == pitches['cello', 'staccato'] for p in pitches.values()))

    def test_ambiguous_truth_is_sparse(self):
        labels = orchestra.labels
        self.assertEqual(labels('winds', 'english horn'), {'cat:flute': 0, 'cat:clarinet': 0})
        self.assertEqual(labels('winds', 'oboe'), {'cat:oboe': 1, 'cat:flute': 0, 'cat:clarinet': 0})
        self.assertEqual(labels('cello', 'pizzicato'), {'cat:cello': 1, 'cat:double bass': 0, 'cat:plucked': 1})
        self.assertEqual(labels('cello', 'staccato')['cat:sustained'], 0)
        self.assertEqual(labels('double bass', 'sustain')['cat:staccato'], 0)
        roll = labels('kit', 'roll')
        self.assertEqual(roll['cat:snare roll'], 1)
        self.assertEqual(roll['cat:rolling'], 1)
        self.assertNotIn('cat:snare', roll)
        self.assertNotIn('cat:swelling', roll)
        self.assertEqual(labels('kit', 'center')['cat:snare roll'], 0)
        self.assertEqual(labels('kit', 'tom')['cat:snare'], 0)
        for case in [('kit', 'fill'), ('winds', 'whistle'), ('double bass', 'staccato')]:
            with self.assertRaises(ValueError):
                labels(*case)

    def test_duplicate_or_invalid_references_fail(self):
        a, b = example(1), example(2)
        allowed = set(a['labels'])
        orchestra.check([a, b], set(), allowed)
        for field in ('id', 'sourceSha256', 'pcmSha256'):
            with self.assertRaisesRegex(ValueError, 'Repeated'):
                orchestra.check([a, dict(b, **{field: a[field]})], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'another set'):
            orchestra.check([a], {a['pcmSha256']}, allowed)
        for bad in [dict(a, cropped=False), dict(a, seconds=28), example(3, 'kit', 'roll')]:
            with self.assertRaisesRegex(ValueError, 'excerpt'):
                orchestra.check([bad], set(), set(bad['labels']))
        for bad in [dict(a, labels={}), dict(a, labels={**a['labels'], 'cat:oboe': True})]:
            with self.assertRaisesRegex(ValueError, 'truth'):
                orchestra.check([bad], set(), allowed)

    def test_manifest_skips_credit_details_and_unknown_pairs(self):
        rows = [dict(example(i, 'winds', kind), url='private') for i, kind in enumerate(orchestra.INSTRUMENTS.values())]
        manifest = orchestra.manifest(rows)
        self.assertEqual(manifest['tags'], ['clarinet', 'flute', 'oboe'])
        self.assertEqual(set(manifest['items'][0]), {'id', 'artist', 'labels', 'seconds', 'sha256', 'pcmSha256', 'cropped'})
        self.assertEqual(orchestra.coverage(rows)['byLabel']['oboe'], dict(positives=1, negatives=2))
        with self.assertRaisesRegex(ValueError, 'positive and negative'):
            orchestra.coverage([rows[0]])

    def test_offline_verification_rejects_changed_labels_or_sources(self):
        rows = [example(i, 'winds', kind) for i, kind in enumerate(orchestra.INSTRUMENTS.values())]
        sources = {'winds': {'licence': 'example'}}
        data = orchestra.manifest(rows)
        mapping = {tag: tag for tag in data['tags']}
        with tempfile.TemporaryDirectory() as tmp, patch.object(orchestra, 'prior_pcm', return_value=set()), \
                patch.object(orchestra, 'vocabulary', return_value=(mapping, {})), \
                patch.object(orchestra, 'verify_audio') as verify_audio, patch.object(orchestra, 'fetch') as fetch:
            work = Path(tmp)
            directory = work / 'catalog-orchestra'
            directory.mkdir()
            test = directory / 'test.json'
            orchestra.write(test, data)
            with patch.multiple(orchestra, CREDITS=orchestra.digest(sources), RECORDS=orchestra.digest(rows),
                                TEST=orchestra.sha(test.read_bytes())):
                report = orchestra.verify_set(work, sources, rows)
                orchestra.write(directory / 'provenance.json', dict(report, sources=sources, items=rows))
                orchestra.write(directory / 'coverage.json', report)
                self.assertEqual(orchestra.verify_saved(work), report)
                self.assertEqual(verify_audio.call_count, 2 * len(rows))
                data['items'][0]['labels'] = {}
                orchestra.write(test, data)
                with self.assertRaisesRegex(ValueError, 'Changed test manifest'):
                    orchestra.verify_saved(work)
                orchestra.write(directory / 'provenance.json', dict(report, sources={}, items=rows))
                with self.assertRaisesRegex(ValueError, 'Changed sources'):
                    orchestra.verify_saved(work)
                fetch.assert_not_called()

    def test_only_long_winds_can_be_cropped(self):
        # No codec tools are needed for the test suite.
        info = SimpleNamespace(channels=1, samplerate=4, duration=31, format='WAV')
        fake = SimpleNamespace(info=lambda _: info, write=lambda path, *a, **kw: path.write_bytes(b'FLAC'))
        with tempfile.TemporaryDirectory() as tmp, patch.dict(sys.modules, {'soundfile': fake}), \
                patch.object(orchestra, 'RATE', 4), patch.object(orchestra, 'verify_audio'), \
                patch('subprocess.check_output') as decode:
            target = Path(tmp) / 'dummy.flac'
            pcm = b'\x00\x20' * 120 + b'\x40\x20' * 4
            decode.return_value = pcm
            result = orchestra.encode(b'example', {'library': 'winds'}, target)
            self.assertEqual((result['seconds'], result['cropped'], result['pcmSha256']),
                             (30, True, orchestra.sha(pcm[:240])))
            with self.assertRaisesRegex(ValueError, 'Unexpected excerpt'):
                orchestra.encode(b'example', {'library': 'kit'}, target)
            decode.return_value = pcm[:100]
            with self.assertRaisesRegex(ValueError, 'Incomplete audio'):
                orchestra.encode(b'example', {'library': 'winds'}, target)
            decode.return_value = bytes(len(pcm))
            with self.assertRaisesRegex(ValueError, 'Silent clip'):
                orchestra.encode(b'example', {'library': 'winds'}, target)


if __name__ == '__main__':
    unittest.main()
