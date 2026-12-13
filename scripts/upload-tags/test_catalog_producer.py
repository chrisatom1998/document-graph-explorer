"""Producer reference contracts. No network, model calls or licensed audio."""
from collections import Counter
from importlib.util import find_spec
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import catalog_producer as producer


class TestProducer(unittest.TestCase):
    def test_sparse_matched_decisions_and_creator_groups(self):
        rows = producer.plan()
        self.assertEqual(producer.digest(rows), producer.PLAN)
        self.assertEqual(len({r['id'] for r in rows}), 42)
        self.assertEqual(len({r['artist'] for r in rows}), 4)
        expected = {
            'Chris Beckstrom': ('cat:drum loop', 9, 11),
            'Gravity Sound': ('cat:laser', 7, 7),
            'Mesostic': ('cat:synth lead', 2, 2),
            'Attosaur': ('cat:fm synth', 2, 2),
        }
        for author, (key, positive, negative) in expected.items():
            group = [r for r in rows if r['author'] == author]
            self.assertEqual(len({r['artist'] for r in group}), 1)
            self.assertTrue(all(set(r['labels']) == {key} for r in group))
            self.assertEqual(Counter(r['labels'][key] for r in group), {1: positive, 0: negative})
        stems = [r for r in rows if r['author'] == producer.LEAD]
        self.assertEqual({r['evidence'] for r in stems if not r['labels']['cat:synth lead']},
                         {'pad track', 'stepped pad'})
        for lead, pad in zip(stems[::2], stems[1::2]):
            self.assertEqual((lead['start'], lead['frames']), (pad['start'], pad['frames']))
        self.assertFalse(any('Laser 4' in r['title'] or 'simulation' in r['title'] for r in rows))

    def test_drum_credit_and_original_only(self):
        row = next(r for r in producer.plan() if r['labels'] == {'cat:drum loop': 1})
        meta = dict(identifier=producer.LOOPS, creator=producer.DRUMS, title='Kit',
                    description='drum loops', licenseurl=producer.LICENCES['CC BY 4.0'])
        item = dict(name=row['title'], source='original', format='WAVE', size='12', sha1='a' * 40, length='15.12')
        archive = dict(metadata=meta, files=[item])
        result = producer.drum_notice(archive, row)
        self.assertIn('127bpm%5Blofi%20analog%20loop%5D', result['url'])
        for key in ('creator', 'identifier', 'licenseurl'):
            with patch.dict(meta, {key: 'changed'}), self.assertRaisesRegex(ValueError, 'licence'):
                producer.drum_notice(archive, row)
        for files in ([], [item, item], [dict(item, source='derivative')]):
            with self.assertRaisesRegex(ValueError, 'WAV'):
                producer.drum_notice(dict(archive, files=files), row)

    def test_commons_rights_and_release_evidence(self):
        row = next(r for r in producer.plan() if r['author'] == producer.GAME)
        source = 'https://drive.google.com/drive/u/0/folders/13bVEtdqLG8cwxCvZ1UEtRHWFwN3JbvQT'
        archived = 'https://web.archive.org/web/20191228085806/https://www.gravitysound.studio/free-music-sound-effects'
        values = dict(Artist=producer.GAME, Credit=f'<a href="{source}">Source</a>', ImageDescription='Laser 1',
                      LicenseShortName='CC BY 4.0', LicenseUrl=producer.LICENCES['CC BY 4.0'])
        meta = {k: dict(value=v) for k, v in values.items()}
        info = dict(extmetadata=meta, size=12, sha1='a' * 40, duration=1,
                    url='https://upload.wikimedia.org/wikipedia/commons/a/ab/Laser.wav?query',
                    descriptionurl='https://commons.wikimedia.org/wiki/File:Laser.wav')
        content = {'*': source + ' ' + archived}
        page = dict(title='File:' + row['title'], imageinfo=[info], revisions=[dict(slots=dict(main=content))])
        self.assertTrue(producer.commons_notice(page, row)['url'].endswith('.wav'))
        for key in ('Artist', 'Credit', 'LicenseUrl', 'LicenseShortName'):
            with patch.dict(meta[key], value='changed'), self.assertRaises(ValueError):
                producer.commons_notice(page, row)
        with patch.dict(content, {'*': source}), self.assertRaisesRegex(ValueError, 'permission'):
            producer.commons_notice(page, row)
        with patch.dict(info, url='https://example.invalid/sound'), self.assertRaisesRegex(ValueError, 'host'):
            producer.commons_notice(page, row)

    @unittest.skipUnless(find_spec('numpy') and find_spec('soundfile'), 'Optional audio dependencies')
    def test_seek_downmix_and_guard_against_silent_cues(self):
        import numpy as np
        import soundfile as sf

        def wav(samples, rate=producer.RATE):
            out = io.BytesIO()
            sf.write(out, np.asarray(samples, dtype='float64'), rate, format='WAV', subtype='FLOAT')
            return out.getvalue()

        stereo = [[0, 0], [.5, .25], [-.25, -.75], [0, 0]]
        seconds = len(stereo) / producer.RATE
        row = dict(start=1, frames=2)
        pcm, cropped = producer.excerpt(wav(stereo), row, seconds)
        self.assertTrue(cropped)
        self.assertEqual(pcm.tolist(), [12288, -16384])
        _, cropped = producer.excerpt(wav(stereo), dict(start=0, frames=None), seconds)
        self.assertFalse(cropped)
        for data in (wav([[.25, -.25]] * 4), wav([[0, 0]] * 4), wav([[2, 2]] * 4), wav(stereo, 8000)):
            with self.assertRaises(ValueError):
                producer.excerpt(data, row, seconds)
        for first, count in ((-1, 1), (2, 3), (1, 0)):
            with self.assertRaisesRegex(ValueError, 'excerpt'):
                producer.excerpt(wav(stereo), dict(start=first, frames=count), seconds)

    def test_overlap_and_label_guard(self):
        row = dict(id='a', labels={'cat:laser': 1}, pcmSha256='hash', seconds=1)
        allowed = {'cat:laser'}
        producer.check([row], set(), allowed)
        for rows, seen in (([row, row], set()), ([row, dict(row, id='b')], set()), ([row], {'hash'})):
            with self.assertRaisesRegex(ValueError, 'Repeated'):
                producer.check(rows, seen, allowed)
        for truth in ({}, {'cat:laser': 2}, {'cat:laser': True}, {'cat:impact': 0}, {'cat:laser': 0, 'x': 1}):
            with self.assertRaisesRegex(ValueError, 'truth'):
                producer.check([dict(row, labels=truth)], set(), allowed)

    def test_offline_missing_source_and_wrong_checksum(self):
        row = producer.plan()[0]
        source = dict(sha1='b' * 40, size=4, url='https://example.invalid/sound')
        with tempfile.TemporaryDirectory() as tmp, patch('catalog_pedals.urlopen') as get:
            folder = Path(tmp)
            with self.assertRaisesRegex(ValueError, 'offline'):
                producer.convert(folder, row, source, False)
            (folder / 'cache').mkdir()
            (folder / 'cache' / source['sha1']).write_bytes(b'abcd')
            with self.assertRaisesRegex(ValueError, 'checksum'):
                producer.convert(folder, row, source, False)
            get.assert_not_called()


if __name__ == '__main__':
    unittest.main()
