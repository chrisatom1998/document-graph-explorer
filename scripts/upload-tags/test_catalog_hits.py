"""Exercise the archive and label checks without downloads or model inference."""
from collections import Counter
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import wave
from zipfile import ZIP_DEFLATED, ZipFile

import catalog_hits as hits


def wave_bytes(rate=hits.RATE, channels=1):
    stream = io.BytesIO()
    with wave.open(stream, 'wb') as w:
        w.setparams((channels, 2, rate, 0, 'NONE', 'not compressed'))
        w.writeframes(b'\x80\x01' * 500 * channels)
    return stream.getvalue()


def fixture():
    """A tiny SFZ kit with the same velocity-layer naming convention."""
    stream = io.BytesIO()
    mapping = []
    with ZipFile(stream, 'w', compression=ZIP_DEFLATED) as archive:
        for key, name in hits.KEYS.items():
            mapping.append(f'<group> key={key} loop_mode=one_shot')
            for layer in range(1, 11):
                file = f'{key}-{name}-{layer}.wav'
                mapping.append(f'<region> sample={file}')
                archive.writestr(hits.PREFIX + file, wave_bytes())
        sfz = '\n'.join(mapping).encode()
        archive.writestr(hits.PREFIX + 'Buskmans_Holiday.sfz', sfz)
    return stream.getvalue(), sfz


def examples():
    return [dict(r, seconds=1., cropped=False, sha256=f'flac{i}', sourceSha256=f'source{i}', pcmSha256=f'pcm{i}')
            for i, r in enumerate(hits.selections())]


class TestHits(unittest.TestCase):
    def test_matched_labels_and_one_group(self):
        rows = examples()
        self.assertEqual(len(rows), 25)
        self.assertEqual(len({r['artist'] for r in rows}), 1)
        self.assertEqual(Counter(r['key'] for r in rows), {35: 3, 41: 3, 43: 3, 45: 3, 47: 3, 48: 10})
        for r in rows:
            key = r['key']
            self.assertEqual(r['labels'], {'cat:conga': int(key in (41, 43, 45, 47)), 'cat:clave': int(key == 48)})
            if key != 48:
                self.assertIn(r['layer'], (1, 5, 10))
        self.assertEqual(hits.coverage(rows)['byLabel'], {
            'conga': dict(positives=12, negatives=13), 'clave': dict(positives=10, negatives=15)})

    def test_keeps_original_samples_and_detects_truncation(self):
        self.assertEqual(hits.pcm(wave_bytes()), b'\x80\x01' * 500)
        for data in [wave_bytes(rate=16000), wave_bytes(channels=2), wave_bytes()[:-2]]:
            with self.assertRaises(ValueError):
                hits.pcm(data)

    def test_incomplete_duplicate_relabelled_or_cropped(self):
        rows = examples()
        allowed = set(rows[0]['labels'])
        hits.check(rows, set(), allowed)
        with self.assertRaisesRegex(ValueError, 'Incomplete'):
            hits.check(rows[:-1], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'another set'):
            hits.check(rows, {'pcm9'}, allowed)
        for key in ('id', 'path', 'sourceSha256', 'pcmSha256'):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'Repeated'):
                hits.check([rows[0] | {key: rows[1][key]}, *rows[1:]], set(), allowed)
        for changes in [dict(artist='two'), dict(labels={'cat:clave': 1}), dict(cropped=True), dict(seconds=0)]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                hits.check([rows[0] | changes, *rows[1:]], set(), allowed)

    def test_archived_assignments_and_ranges(self):
        data, sfz = fixture()
        with patch.multiple(hits, ZIP_SIZE=len(data), TAIL_SIZE=len(data), TAIL_SHA=hits.sha(data), MAP_SHA=hits.sha(sfz)):
            entries = hits.archive_plan(data)
            self.assertEqual(len(entries), 25)
            for entry in entries:
                start = entry['start']
                raw = hits.extract(data[start:start + entry['size']], entry)
                self.assertEqual(raw, wave_bytes())
            with patch.object(hits, 'MAP_SHA', 'changed'), self.assertRaisesRegex(ValueError, 'instrument map'):
                hits.archive_plan(data)
            with self.assertRaisesRegex(ValueError, 'archive directory'):
                hits.archive_plan(data[:-1])

    def test_licence_checked_first_and_no_network_in_verify_mode(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(hits, 'fetch', return_value=b'changed') as fetch:
            folder = Path(temp)
            (folder / 'AVL-Drumkits-Licence.pdf').write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'licence'):
                hits.inputs(folder, False)
            fetch.assert_not_called()
            with self.assertRaisesRegex(ValueError, 'licence'):
                hits.inputs(folder, True)
            fetch.assert_called_once()


if __name__ == '__main__':
    unittest.main()
