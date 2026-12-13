"""Offline controls for source restrictions, matching, cropping and manifests."""
from importlib.util import find_spec
import io
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

import catalog_voices as voices


def studio_pair(number):
    name = f'aria{number}-nacta'
    row = {'file name': name + '.wav', 'source': 'NACTA', 'phrase': 'yes', 'accompaniment': 'yes',
           'artist': 'Studio singer', 'work': str(number)}
    vocal = f'JaCRC-recordings/{name}.wav'
    instrument = f'JaCRC-recordings/JaCRC-accompaniment-recordings/{name}-jh.wav'
    annotation = f'JaCRC-annotations/2-phrase-syllable/{name}_phrase.txt'
    return row, vocal, instrument, annotation


def example(kind):
    return dict(id='voices:' + kind, kind=kind, library='jingju', labels=voices.labels(kind),
                artist=kind, pair='p', singer='s', work='w', annotation='a', path=kind + '.wav',
                sourceSeconds=90, first=voices.RATE, last=5 * voices.RATE, seconds=4, cropped=True,
                sourceSha256='source-' + kind, pcmSha256='pcm-' + kind, sha256='flac-' + kind)


class TestVoices(unittest.TestCase):
    def test_zip64_suffix_and_paired_selection(self):
        stream = io.BytesIO()
        rows = []
        with patch.object(zipfile, 'ZIP64_LIMIT', 128), \
                zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('preamble', bytes(range(255)))
            for i in (3, 2, 1, 4, 5):
                row, vocal, instrument, annotation = studio_pair(i)
                if i == 4:
                    row.update(artist='Different singer', work='1')
                rows.append(row)
                archive.writestr(vocal, bytes(i * 200))
                archive.writestr(instrument, bytes(i * 200 + 1))
                archive.writestr(annotation, '1.10\t5.12\tfirst line\n8.31\t14.45\tsecond line')
            archive.writestr('end', 'end')
        raw = stream.getvalue()
        with zipfile.ZipFile(voices.ZipSuffix(raw[128:], len(raw))) as archive:
            files = archive.infolist()
            members = {a.filename: (a, b) for a, b in zip(files, files[1:])}
            # Annotations are a separate, complete ZIP in the real release.
            with zipfile.ZipFile(io.BytesIO(raw)) as annotations:
                pairs = list(voices.candidates(rows, annotations, members))
        self.assertEqual(len(pairs), 5)
        entries = list(voices.paired_entries(pairs, members))
        self.assertEqual([x['kind'] for x in entries], ['vocal', 'instrument'] * 2)
        self.assertEqual([x['expanded'] for x in entries], [200, 201, 400, 401])
        for item in entries:
            self.assertEqual((item['first'], item['last']), (48510, 225792))
            start = item['start']
            self.assertEqual(voices.extract(raw[start:start + item['size']], item), bytes(item['expanded']))

    def test_no_unlicensed_or_incomplete_sources(self):
        row, vocal, instrument, annotation = studio_pair(1)
        with zipfile.ZipFile(io.BytesIO(), 'w') as annotations:
            annotations.writestr(annotation, '0.00\t3.40\tlyric')
            rows = [dict(row, source=site) for site in ('SVAD', 'commercial', 'QM', 'DX')]
            rows.extend([dict(row, accompaniment=''), dict(row, phrase=''),
                         dict(row, **{'file name': 'name-nacta-S1.wav'})])
            self.assertEqual(list(voices.candidates(rows, annotations, {vocal, instrument})), [])
            with self.assertRaisesRegex(ValueError, 'Incomplete pair'):
                list(voices.candidates([row], annotations, {vocal}))

    def test_creator_notice_must_match_the_wav(self):
        page = voices.BANK + '/hush-short-man-s1075.html'
        data = {'@type': 'AudioObject', 'url': page, 'author': {'name': 'Joseph Sardin'},
                'license': voices.BANK + '/licenses.html', 'description': 'A man asks for silence',
                'encoding': [{'contentUrl': voices.BANK + '/UPLOAD/bwf-en/1075.wav'}]}
        script = '<script type="application/ld+json">' + json.dumps(data) + '</script>'
        html = 'CC0 (public domain)' + script
        self.assertEqual(voices.bank_credit('1075', page, html)['description'], data['description'])
        for changed in (script, html.replace('1075.wav', '1076.wav'), html.replace('Joseph', 'Anonymous')):
            with self.assertRaises(ValueError):
                voices.bank_credit('1075', page, changed)

    def test_only_known_labels_are_compared(self):
        self.assertEqual(voices.labels('vocal'), {'cat:acapella': 1, 'cat:vocal phrase': 1})
        self.assertEqual(voices.labels('instrument'), {'cat:acapella': 0, 'cat:vocal phrase': 0})
        for kind in ('shush', 'sigh', 'blow'):
            self.assertEqual(voices.labels(kind), {'cat:vocal shush': int(kind == 'shush')})
        with self.assertRaises(ValueError):
            voices.labels('unknown')

    def test_changed_or_overlapping_pair_fails(self):
        vocal, instrument = example('vocal'), example('instrument')
        allowed = set(vocal['labels'])
        voices.check([vocal, instrument], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'another set'):
            voices.check([vocal, instrument], {vocal['pcmSha256']}, allowed)
        for update in ({'pcmSha256': vocal['pcmSha256']}, {'sourceSeconds': 91}, {'annotation': 'b'},
                       {'labels': vocal['labels']}, {'first': 0, 'last': 4 * voices.RATE}):
            with self.assertRaises(ValueError):
                voices.check([vocal, dict(instrument, **update)], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'Unmatched phrase'):
            voices.check([vocal], set(), allowed)

    @unittest.skipUnless(find_spec('numpy') and find_spec('soundfile'), 'Optional audio dependencies')
    def test_exact_crop_on_resampled_clock(self):
        info = SimpleNamespace(format='WAV', channels=1, samplerate=48000, duration=1)
        pcm = bytes(range(20))
        entry = dict(first=3, last=9)
        with patch.object(voices, 'RATE', 10), patch('soundfile.info', return_value=info), \
                patch('soundfile.write'), patch('subprocess.check_output', return_value=pcm) as decode, \
                patch.object(Path, 'read_bytes', return_value=b'encoded'):
            result = voices.phrase(b'header', entry, Path('unused'))
            self.assertEqual(result['pcmSha256'], voices.sha(pcm[6:18]))
            self.assertEqual(result['seconds'], .6)
            decode.return_value = pcm[:10]
            with self.assertRaisesRegex(ValueError, 'Incomplete recording'):
                voices.phrase(b'header', entry, Path('unused'))
            decode.return_value = bytes(20)
            with self.assertRaisesRegex(ValueError, 'Silent phrase'):
                voices.phrase(b'header', entry, Path('unused'))


if __name__ == '__main__':
    unittest.main()
