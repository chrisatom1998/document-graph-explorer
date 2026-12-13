"""Offline checks on invented evidence and pages. No network, media or PyArrow."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import catalog_rare as rare


URL = 'https://freesound.org/people/Example_artist/sounds/2042/'
PAGE = '''
<h1><a href="/people/Example_artist/sounds/2042/">SYNTH PLUCK</a></h1>
<div data-user-id="81" data-sound-id="2042" data-duration="2.7" data-title="Synth Pluck"></div>
<div id="soundDescriptionSection"><p>Pluck created in a synthesizer</p></div>
<a href="/browse/tags/synth/">synth</a>
<a href="/browse/tags/pluck/">pluck</a>
<a href="https://creativecommons.org/licenses/by/4.0/">Attribution</a>
<div data-sound-page-url="https://freesound.org/s/2042/"
     data-static-file-url="https://cdn.freesound.org/previews/2/2042_81-hq.mp3"></div>
'''


def clip():
    return rare.metadata('2042', URL, PAGE)


class TestRareCreatorReferences(unittest.TestCase):
    def test_require_explicit_terms(self):
        for tag, title, words, description in [
            ('foghorn bass', 'Blast', ['Bass', 'blast', 'synth', 'foghorn'], ''),
            ('record stop', 'Tape-Stop FX', ['tapestop'], ''),
            ('gritty', 'Gritty Bass', [], ''),
            ('synth pluck', '', ['pluck', 'synth'], ''),
            ('woody', 'Percussion', [], 'Wood-like percussion'),
            ('woody', '', ['percussion', 'dry', 'woody'], ''),
        ]:
            with self.subTest(tag=tag):
                self.assertEqual(rare.evidence(title, words, description)[0], tag)
        for source in [
            ('Harbor', ['bass', 'foghorn'], 'A blast on the water'),
            ('Foghorn', ['synth', 'blast'], 'Synthesized ship horn'),
            ('Wood block', ['wooden', 'dry', 'percussion'], 'A hard strike'),
            ('Electric guitar', ['pluck'], 'Finger pluck'),
            ('Gritty floor', ['gritty'], 'Dragged an object'),
            ('Press stop on a tape player', ['stop', 'tape'], ''),
        ]:
            with self.subTest(source=source), self.assertRaises(ValueError):
                rare.evidence(*source)

    def test_no_redirect_to_another_site_or_id(self):
        for bad in [URL.replace('2042', '1234'), URL.replace('.org/', '.org.example/'),
                    URL.replace('Example_artist', '..'), URL.replace('https:', 'http:')]:
            with tempfile.TemporaryDirectory() as tmp, patch.object(rare, 'request', return_value=bad) as request:
                with self.assertRaisesRegex(ValueError, 'URL'):
                    rare.lookup(Path(tmp), 2042)
                request.assert_called_once_with('https://freesound.org/s/2042/', head=True)

    def test_account_licence_and_duration(self):
        self.assertEqual(clip()['labels'], ['synth pluck'])
        for page in [PAGE.replace('2042_81', '2042_82'), PAGE.replace('2042_81', '2043_81'),
                     PAGE.replace('/by/', '/by-nc/'), PAGE.replace('2.7', '31.0'),
                     PAGE.replace('Example_artist', 'Another')]:
            with self.subTest(page=page), self.assertRaises(ValueError):
                rare.metadata('2042', URL, page)

    def test_reject_reused_creators_and_accounts(self):
        row = clip()
        used = dict(id=set(), artist=set(), account=set())
        history = set(), 1000
        rare.validate_sources([row], used, history)
        for key in used:
            occupied = {**used, key: {row[key]}}
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'Reused'):
                rare.validate_sources([row], occupied, history)
        with self.assertRaisesRegex(ValueError, 'Repeated'):
            rare.validate_sources([row, row], used, history)
        with patch.object(rare, 'protected', return_value=False):
            for old in [({row['artist']}, 1000), (set(), 2042)]:
                with self.assertRaisesRegex(ValueError, 'historical training'):
                    rare.validate_sources([dict(row, protected=False)], used, old)

    def test_unknown_labels_intact_audio_and_pcm_deduplication(self):
        row = dict(clip(), seconds=2.7, cropped=False, pcmSha256='pcm', sha256='flac')
        with patch.object(rare, 'RECORDS', rare.digest([row])), patch.object(rare, 'verify_audio'):
            manifest = rare.verify_result(Path('.'), [row], set())
            self.assertEqual(manifest['items'][0]['labels'], {'cat:synth pluck': 1})
            with self.assertRaisesRegex(ValueError, 'Repeated recording'):
                rare.verify_result(Path('.'), [row], {'pcm'})
            with self.assertRaisesRegex(ValueError, 'Changed source'):
                rare.verify_result(Path('.'), [dict(row, title='Changed')], set())
        row['cropped'] = True
        with patch.object(rare, 'RECORDS', rare.digest([row])), self.assertRaisesRegex(ValueError, 'Incomplete'):
            rare.verify_result(Path('.'), [row], set())


if __name__ == '__main__':
    unittest.main()
