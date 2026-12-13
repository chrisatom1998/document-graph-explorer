"""Offline checks for test-only vocal source contrasts."""
from importlib.util import find_spec
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import catalog_ensemble as ensemble


class TestEnsemble(unittest.TestCase):
    def test_only_explicit_contrasts_are_scored(self):
        percussion = {'cat:beatbox': 1, 'cat:choir': 0, 'cat:vocal chant': 0}
        self.assertEqual(ensemble.labels('study', 'PowerKick_au.wav'), percussion)
        self.assertEqual(ensemble.labels('study', 'HummingKick_au.wav'), {**percussion, 'cat:vocal hum': 0})
        self.assertEqual(ensemble.labels('beatboxset1', 'performance'), {'cat:beatbox': 1})
        self.assertEqual(ensemble.labels('choir', 'warmup'), {'cat:choir': 1, 'cat:beatbox': 0})
        self.assertEqual(ensemble.labels('chant', 'monks'), {'cat:vocal chant': 1})
        self.assertEqual(ensemble.labels('hum', 'sfx'), {'cat:vocal hum': 1})
        with self.assertRaisesRegex(ValueError, 'Unknown source'):
            ensemble.labels('unknown', 'Humming')

    def test_room_microphone_only_and_active_singers_required(self):
        row = dict(Condition='C1', Singing_Group='Choir', Vocal_Content='Mixed', Duration='12.0',
                   Path='session', Singer_Roles=','.join(['S'] * 11 + ['N'] * 5), Song='exercise')
        member = SimpleNamespace(header_offset=105, file_size=300, compress_size=70, CRC=0,
                                 flag_bits=0, compress_type=8)
        block = member, SimpleNamespace(header_offset=260)
        members = {'C1/session/audio_ORTF_L_song.wav': block, 'C1/session/audio_ORTF_R_song.wav': block}

        def select(rows, archive):
            return list(ensemble.choir_entries(rows, archive, 'url', {}))

        entries = select([row, dict(row, Vocal_Content='Male-only'), dict(row, Singing_Group='Other')], members)
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['singers'], 11)
        self.assertEqual(entries[0]['path'], 'C1/session/audio_ORTF_L_song.wav')
        self.assertEqual((entries[0]['offset'], entries[0]['size']), (105, 155))
        with self.assertRaisesRegex(ValueError, 'choir'):
            select([dict(row, Singer_Roles=','.join(['S'] + ['N'] * 15))], members)
        with self.assertRaisesRegex(ValueError, 'microphone'):
            select([row], {})
        with self.assertRaisesRegex(ValueError, 'microphone'):
            select([row], {**members, 'C1/session/audio_ORTF_L_other.wav': block})
        with self.assertRaisesRegex(ValueError, 'range'):
            select([row], {'C1/session/audio_ORTF_L_song.wav': (member, member)})

    def test_group_units_follow_shared_performers(self):
        def two(kind):
            return [dict(library=kind, title=str(n)) for n in range(2)]

        performers = [dict(library='beatboxset1', title=n, performer=n) for n in ('A', 'B')]
        with patch.object(ensemble, 'beatbox_study', return_value=two('study')), \
                patch.object(ensemble, 'multivox', return_value=two('choir')), \
                patch.object(ensemble, 'beatboxset', return_value=performers), \
                patch.object(ensemble, 'chanting', return_value=two('chant')[0]), \
                patch.object(ensemble, 'humming', return_value=two('hum')[0]):
            rows = ensemble.plan(Path('.'), False)
        self.assertEqual(len({r['id'] for r in rows}), 8)
        self.assertEqual(rows[0]['artist'], rows[1]['artist'])
        self.assertEqual(rows[2]['artist'], rows[3]['artist'])
        self.assertEqual(len({r['artist'] for r in rows}), 6)

    def test_hum_requires_voice_artist_license_and_media_evidence(self):
        page = '''<meta name="dcterms.title" content="Ghostly Humming">
        <meta name="dcterms.creator" content="Nocturnal_Vanguard">
        AuraVoice, recorded in past projects. field_art_tags_tid=humming
        <div class='license-icon'><a href='http://creativecommons.org/publicdomain/zero/1.0/'>CC0</a></div>
        <a href="https://opengameart.org/sites/default/files/ghostly_humming.ogg" download="ghostly_humming.ogg">'''
        with patch.object(ensemble, 'source', return_value=page.encode()) as source:
            self.assertEqual(ensemble.humming(Path('.'), False)['terms'], 'CC0')
            for field in ('Nocturnal_Vanguard', 'publicdomain/zero', 'AuraVoice', 'field_art_tags_tid=humming',
                          'ghostly_humming.ogg', 'Ghostly Humming'):
                source.return_value = page.replace(field, 'other').encode()
                with self.assertRaisesRegex(ValueError, 'CC0 notice'):
                    ensemble.humming(Path('.'), False)

    def test_unverified_rights_and_publisher_checksum_block_sources(self):
        with patch.object(ensemble, 'source') as source:
            source.return_value = b'{"doi":"10.5281/zenodo.4264747","metadata":{"license":{"id":"other"}}}'
            with self.assertRaisesRegex(ValueError, 'licence'):
                ensemble.zenodo(Path('.'), '4264747', False)
            source.return_value = b'{"metadata":{"creator":"Dan Stowell","licenseurl":"unknown"}}'
            with self.assertRaisesRegex(ValueError, 'licence'):
                list(ensemble.beatboxset(Path('.'), False))
            source.return_value = b'test'
            with self.assertRaisesRegex(ValueError, 'publisher checksum'):
                ensemble.raw_audio(Path('.'), dict(library='study', title='audio', size=4, url='url',
                                                   publisherChecksum='md5:wrong'), False)

    def test_offline_verification_never_fetches_missing_media(self):
        with tempfile.TemporaryDirectory() as tmp, patch('subprocess.check_output') as download:
            with self.assertRaisesRegex(ValueError, 'offline source'):
                ensemble.source(Path(tmp) / 'missing', ensemble.ARCHIVE + 'sample', False)
            download.assert_not_called()

    def test_changed_truth_group_duration_and_repeated_recordings_fail(self):
        item = dict(id='ensemble:id', library='hum', title='take1', labels={'cat:vocal hum': 1}, artist='person')
        row = dict(item, pcmSha256='pcm', sourceSha256='source', cropped=True, seconds=30, sourceSeconds=45)
        allowed = set(row['labels'])
        ensemble.check([row], [item], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'another set'):
            ensemble.check([row], [item], {'pcm'}, allowed)
        with self.assertRaisesRegex(ValueError, 'Repeated pcm'):
            duplicate = dict(row, id='ensemble:other', title='take2', sourceSha256='different')
            ensemble.check([row, duplicate], [item, item], set(), allowed)
        for change in (dict(labels={'cat:vocal hum': True}), dict(labels={'cat:vocal hum': 0}),
                       dict(artist='other'), dict(cropped=False), dict(seconds=31), dict(seconds=29)):
            with self.assertRaises(ValueError):
                ensemble.check([dict(row, **change)], [item], set(), allowed)

    @unittest.skipUnless(find_spec('numpy') and find_spec('soundfile'), 'Optional audio dependencies')
    def test_exact_prefix_and_silent_audio_rejection(self):
        row = dict(id='ensemble:123', title='file', library='chant')
        with patch.object(ensemble, 'RATE', 2), patch('soundfile.write'), \
                patch('subprocess.check_output', return_value=bytes(range(150))) as decode, \
                patch.object(Path, 'read_bytes', return_value=b'flac'):
            record = ensemble.convert(Path('.'), row, 'original')
            self.assertEqual((record['seconds'], record['sourceSeconds'], record['cropped']), (30, 37.5, True))
            self.assertEqual(record['pcmSha256'], ensemble.sha(bytes(range(120))))
            decode.return_value = bytes(range(120))
            self.assertFalse(ensemble.convert(Path('.'), row, 'original')['cropped'])
            decode.return_value = bytes(150)
            with self.assertRaisesRegex(ValueError, 'Silent'):
                ensemble.convert(Path('.'), row, 'original')


if __name__ == '__main__':
    unittest.main()
