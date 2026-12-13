"""Offline tests for the additional source-grouped instrument controls."""
from importlib.util import find_spec
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import catalog_solos as solos


def available():
    return {k: set() for k in ('artist', 'account', 'id')}


def water_page():
    return '''<a href="/people/mantrasonica/sounds/842360/">
    data-title="waterphone_tapping_Jan172026" data-sound-id="842360" data-user-id="12020799"
    data-duration="72.925" href="https://creativecommons.org/licenses/by/4.0/"
    src="https://cdn.freesound.org/previews/842/842360_12020799-hq.mp3"
    One minute of tapping sounds on the Waterphone. Built by Richard A. Waters.
    '''


class TestSolos(unittest.TestCase):
    def test_comparisons_exclude_unknown_accompaniment_and_unrelated_instruments(self):
        self.assertEqual(solos.labels('oboe', 'study'), {'cat:bassoon': 0})
        self.assertEqual(solos.labels('sitar', 'sample'), {'cat:sitar': 1})
        self.assertEqual(solos.labels('steel guitar', 'Pedal_Steel_demo_of_E9_sound.ogg'), {'cat:steel guitar': 1})
        self.assertEqual(solos.labels('steel guitar', 'tuning'),
                         {'cat:mandolin': 0, 'cat:steel guitar': 1, 'cat:sitar': 0})
        self.assertEqual(solos.labels('marimba', 'solo'),
                         {'cat:waterphone': 0, 'cat:vibraphone': 0, 'cat:marimba': 1})
        with self.assertRaises(ValueError):
            solos.labels('anonymous', 'effect')

    def test_matching_rights_are_per_recording(self):
        entry = solos.wiki_entry(*solos.WIKI[1])
        page = f'''<a href="{entry['url']}">Sitar</a>
        Sitar is an Indian Classical music instrument. Author Sanath311
        <span class="licensetpl&#95;short">CC BY-SA 3.0</span>
        <span class="licensetpl&#95;link">http://creativecommons.org/licenses/by-sa/3.0</span>'''
        solos.wiki_notice(entry, page)
        for removed in (entry['url'], entry['evidence'], entry['author'], 'CC BY-SA 3.0', 'licenses/by-sa'):
            with self.assertRaises(ValueError):
                solos.wiki_notice(entry, page.replace(removed, 'unknown') + ' Footer CC0')
        mandolin = solos.wiki_entry(*solos.WIKI[0])
        text = mandolin['url'] + ' ' + mandolin['evidence'] + ' Will Taylor'
        with self.assertRaisesRegex(ValueError, 'public domain'):
            solos.wiki_notice(mandolin, text)

    def test_licence_creator_account_and_preview_checks(self):
        text = water_page()
        info = solos.freemedia('842360', text, available())
        self.assertEqual(info['sourceSeconds'], 72.925)
        self.assertEqual(info['account'], '12020799')
        for token in ('842360', 'mantrasonica', '/by/', 'waterphone_tapping', 'Richard A. Waters', '12020799-hq'):
            with self.assertRaises(ValueError):
                solos.freemedia('842360', text.replace(token, 'different'), available())
        for field, value in [('artist', 'mantrasonica'), ('account', '12020799'), ('id', '842360')]:
            with self.assertRaisesRegex(ValueError, 'previously used'):
                solos.freemedia('842360', text, dict(available(), **{field: {value}}))
        with patch.object(solos, 'protected', return_value=False), self.assertRaisesRegex(ValueError, 'Unprotected'):
            solos.freemedia('842360', text, available())

    def test_video_entries_target_the_indicated_rendition(self):
        videos = [solos.wiki_entry(*e) for e in solos.WIKI if e[0] in ('oboe', 'marimba')]
        self.assertEqual(len(videos), 2)
        for item in videos:
            self.assertIn('/transcoded/', item['url'])
            self.assertTrue(item['url'].endswith('.240p.vp9.webm'))
            self.assertEqual(item['licence'], 'https://creativecommons.org/licenses/by/3.0/')

    def test_changed_group_excerpt_or_overlap_fails(self):
        item = dict(id='solos:key', kind='marimba', url='track', artist='group', labels=solos.labels('marimba', 'solo'))
        row = dict(item, sourceSha256='source', pcmSha256='pcm', cropped=True, seconds=20, start=15, end=35)
        allowed = set(item['labels'])
        solos.check([row], [item], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'another set'):
            solos.check([row], [item], {'pcm'}, allowed)
        with self.assertRaisesRegex(ValueError, 'Repeated pcm'):
            solos.check([row, dict(row, id='other', url='other', sourceSha256='other')], [item, item], set(), allowed)
        for update in (dict(artist='other'), dict(labels={'cat:marimba': 1}), dict(end=34), dict(start=0, end=20),
                       dict(cropped=False), dict(seconds=31)):
            with self.assertRaises(ValueError):
                solos.check([dict(row, **update)], [item], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'Incomplete selection'):
            solos.check([], [item], set(), allowed)

    @unittest.skipUnless(find_spec('numpy') and find_spec('soundfile'), 'Optional audio dependencies')
    def test_exact_private_excerpt_and_rejected_silence(self):
        item = dict(kind='marimba', format='matroska')
        with patch.object(solos, 'RATE', 2), patch('soundfile.write'), \
                patch('subprocess.check_output', return_value=bytes(range(150))) as decode, \
                patch.object(Path, 'read_bytes', return_value=b'encoded'):
            record = solos.convert(b'input', item, Path('unused'))
            self.assertEqual(record['seconds'], 20)
            self.assertEqual(record['pcmSha256'], solos.sha(bytes(range(60, 140))))
            decode.return_value = bytes(139)
            with self.assertRaisesRegex(ValueError, 'Incomplete excerpt'):
                solos.convert(b'input', item, Path('unused'))
            decode.return_value = bytes(140)
            with self.assertRaisesRegex(ValueError, 'Silent recording'):
                solos.convert(b'input', item, Path('unused'))

    def test_missing_offline_pages_do_not_trigger_downloads(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(solos, 'fetch') as fetch:
            with self.assertRaisesRegex(ValueError, 'offline source'):
                solos.source(Path(tmp) / 'missing', 'https://example.org', False)
            fetch.assert_not_called()


if __name__ == '__main__':
    unittest.main()
