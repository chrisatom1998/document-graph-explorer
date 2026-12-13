"""Offline tests of recording identity, licences and explicit instrument contrasts."""
from collections import Counter
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import catalog_strings as strings


def sample(kind):
    return dict(id='strings:' + kind, artist='test:' + kind, labels=strings.labels(kind),
                kind=kind, seconds=2, sourceSeconds=2, cropped=False, sha256='flac-' + kind,
                pcmSha256='pcm-' + kind, sourceSha256='source-' + kind)


class TestStrings(unittest.TestCase):
    def test_plan_compares_only_related_instruments(self):
        kinds = [kind for kind, _ in strings.samples()]
        for _, _, kind, ids, number, _ in strings.PACKS:
            self.assertIn(number, ids)
            kinds.extend([kind] * len(ids))
        self.assertEqual(Counter(kinds), {'banjo': 10, 'ukulele': 10, 'kalimba': 10, 'jaw harp': 10,
                                         'lyre': 2, 'zither': 3})
        self.assertEqual(strings.labels('lyre'), {'cat:banjo': 0, 'cat:ukulele': 0})
        self.assertEqual(strings.labels('jaw harp'), {'cat:jaw harp': 1, 'cat:kalimba': 0})
        self.assertEqual(strings.labels('ukulele'), {'cat:banjo': 0, 'cat:ukulele': 1})
        self.assertEqual(strings.labels('kalimba'), {'cat:jaw harp': 0, 'cat:kalimba': 1})
        with self.assertRaisesRegex(ValueError, 'Unexpected instrument'):
            strings.labels('unknown')
        urls = [strings.sample_url(kind, path) for kind, path in strings.samples()]
        self.assertEqual(len(set(urls)), 15)
        self.assertTrue(any('F%234.wav' in url for url in urls))

    def test_pack_licence_and_account_must_belong_to_selected_clip(self):
        page = '''
          <div data-sound-id="4444" data-username="Demo" data-user-id="909" data-title="Kalimba 4"
               data-duration="1.5" data-mp3="https://cdn.freesound.org/previews/4/4444_909-lq.mp3">
          <a href="/people/Demo/sounds/4444/"></a>
          <a href="/people/Demo/packs/22/"></a>
          <span title="License: Creative Commons 0"></span>
          <div data-sound-id="5555"><span title="License: Creative Commons 0"></span>
        '''

        def parse(body):
            return strings.description(body, 'Demo', 4444, 22, 'kalimba', {'account': '909'})

        row = parse(page)
        self.assertEqual(row['preview'], 'https://cdn.freesound.org/previews/4/4444_909-hq.mp3')
        self.assertEqual(row['artist'], 'freesound-user:demo')
        self.assertEqual(row['licence'], strings.LICENCE)
        for token in ['License: Creative Commons 0', '/packs/22/', '4444_909', 'Kalimba',
                      'data-user-id="909"', 'data-username="Demo"']:
            with self.subTest(token=token), self.assertRaises(ValueError):
                parse(page.replace(token, 'other', 1))

    def test_exclusion_rules_check_account_author_id_and_snapshot(self):
        row = dict(username='Demo', artist='freesound-user:demo', protected=False, soundId='4444', account='909',
                   preview='https://cdn.freesound.org/previews/4/4444_909-hq.mp3', licence=strings.LICENCE,
                   sourceSeconds=1.5)
        known = dict(artist=set(), account=set(), id=set())
        with patch.object(strings, 'protected', return_value=False):
            strings.check_sources([row], known, (set(), 4443))
            for field, value in [('id', '4444'), ('account', '909'), ('artist', 'demo')]:
                with self.assertRaisesRegex(ValueError, 'Reused'):
                    strings.check_sources([row], known | {field: {value}}, (set(), 4443))
            for history in [({'demo'}, 4443), (set(), 4444)]:
                with self.assertRaisesRegex(ValueError, 'historical'):
                    strings.check_sources([row], known, history)

    def test_reject_reused_pcm_unknown_labels_crops_and_truncation(self):
        row = sample('banjo')
        allowed = set(row['labels'])
        strings.check([row], set(), allowed)
        with self.assertRaisesRegex(ValueError, 'another set'):
            strings.check([row], {row['pcmSha256']}, allowed)
        with self.assertRaisesRegex(ValueError, 'Repeated pcm'):
            strings.check([row, sample('ukulele') | {'pcmSha256': row['pcmSha256']}], set(), allowed)
        for edit in [dict(labels=strings.labels('ukulele')), dict(cropped=True), dict(seconds=1),
                     dict(preview='sample', seconds=1.5), dict(labels={'cat:banjo': 1})]:
            with self.assertRaises(ValueError):
                strings.check([row | edit], set(), allowed)

    def test_offline_replay_checks_sources_and_scoring_manifest(self):
        rows = [sample(k) for k in ['ukulele', 'banjo', 'kalimba', 'jaw harp']]
        sources = {'banjo': {'licence': strings.LICENCE}}
        data = strings.manifest(rows)
        with tempfile.TemporaryDirectory() as tmp, patch.object(strings, 'previous', return_value={'pcmSha256': set()}), \
                patch.object(strings, 'vocabulary', return_value=({k: k for k in data['tags']}, {})), \
                patch.object(strings, 'verify_audio') as audio, patch.object(strings, 'fetch') as remote, \
                patch.object(strings, 'request') as request:
            work = Path(tmp)
            directory = work / 'catalog-strings'
            directory.mkdir()
            test = directory / 'test.json'
            strings.write(test, data)
            with patch.multiple(strings, RECORDS=strings.digest([sources, rows]), TEST=strings.sha(test.read_bytes())), \
                    patch.object(strings, 'plan', return_value=(sources, [])), \
                    patch.object(strings, 'PLAN', strings.digest([sources, []])), \
                    patch.object(strings, 'historical_uploaders', return_value=(set(), 0)), \
                    patch.object(strings, 'collect', return_value=rows):
                report = strings.prepare(work, True)
                self.assertEqual(strings.prepare(work, False), report)
                self.assertEqual(audio.call_count, 2 * len(rows))
                data['items'][0]['labels'] = {}
                strings.write(test, data)
                with self.assertRaisesRegex(ValueError, 'Changed test manifest'):
                    strings.prepare(work, False)
                provenance = json.loads((directory / 'provenance.json').read_text())
                strings.write(directory / 'provenance.json', provenance | dict(sources={}))
                with self.assertRaisesRegex(ValueError, 'Changed recordings or sources'):
                    strings.prepare(work, False)
                remote.assert_not_called()
                request.assert_not_called()


if __name__ == '__main__':
    unittest.main()
