"""Synthetic, offline cases for the fresh-uploader catalog supplement."""
from collections import Counter
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import catalog_extra as extra


def row(number, author, *labels):
    return dict(id=str(number), artist=author, labels=list(labels), evidence={tag: 'tag:' + tag for tag in labels})


class TestCatalogSupplement(unittest.TestCase):
    def test_conservative_terms_and_context(self):
        match = extra.make_matcher()
        self.assertEqual(match('Jew’s-Harp.wav', 'jaw_harp'), {'jaw harp': 'tag:jaw harp'})
        self.assertEqual(match('singing bowls.wav', ''), {'singing bowl': 'title:singing bowls'})
        self.assertEqual(match('shhh...', ''), {'vocal shush': 'title:shhh'})
        self.assertEqual(match('slide', 'slideguitar'), {'steel guitar': 'tag:slideguitar'})
        self.assertIn('pitched vocal', match('recording', 'voice,pitch-shift'))
        self.assertIn('vinyl crackle', match('vinyl', 'crackling'))
        self.assertIn('ride cymbal', match('ride', 'drums'))
        self.assertIn('808 bass', match('808_bass.wav', ''))
        self.assertNotIn('808 bass', match('808 kick', 'drum,bass'))
        self.assertEqual(match('Warm up at the piano', 'warmup'), {})
        self.assertEqual(match('A bus ride in May', 'fog,air,steel,ride'), {})
        self.assertEqual(match('Sharpener.wav', 'hum,crackle,roll,mandolines,handclapper'), {})
        self.assertEqual(match('not a banjo', 'banjo'), {})
        self.assertIn('nasal', match('Oh no', 'voice,nasal,oh-no'))
        self.assertEqual(match('no voice', 'voice,nasal'), {})
        self.assertIn('gritty', match('kick.wav', 'kick,dirty,distorted'))
        self.assertNotIn('breakbeat', match('kick.wav', 'kick,amen-break'))
        self.assertEqual(match('brushing teeth', 'dirty,talkbox'), {})
        self.assertNotIn('vocal phrase', match('birds', 'singing,loop'))
        self.assertNotIn('vocal phrase', match('African Grey singing a melody', 'singing,melody'))
        self.assertNotIn('vocal phrase', match('bass loop', 'vocal,bass'))
        self.assertNotIn('bass growl', match('creature', 'growl,bass'))
        self.assertNotIn('wobble bass', match('elastic band', 'wobble,bass'))
        self.assertIn('brass synth', match('brass', 'wavesimd'))
        patch = match('WaveSimD.loop.lead.vocal', 'waveterm')
        self.assertIn('vocal-like synth', patch)
        self.assertNotIn('vocal phrase', patch)

    def test_license_id_and_duration(self):
        def page(licence, number=1001, seconds=3):
            return (f'<a href="https://creativecommons.org/{licence}/">CC</a>'
                    f'<span data-duration="{seconds}"></span>'
                    f'<a href="https://cdn.freesound.org/previews/1/{number}_82-hq.mp3"></a>')

        for licence in ['publicdomain/zero/1.0', 'licenses/by/3.0', 'licenses/by/4.0']:
            result = extra.inspect_page('1001', page(licence))
            self.assertEqual(result['sourceSeconds'], 3)
            self.assertEqual(result['account'], '82')
            self.assertEqual(result['licence'], f'https://creativecommons.org/{licence}/')
        for licence in ['licenses/by-nc/4.0', 'licenses/by-nd/3.0', 'licenses/by-sa/4.0', 'licenses/by-nc-sa/3.0']:
            self.assertEqual(extra.inspect_page('1001', page(licence))['dropped'], 'licence')
        good = page('licenses/by/4.0')
        self.assertEqual(extra.inspect_page('1001', good + page('licenses/by-nc/4.0'))['dropped'], 'unknown licence')
        self.assertEqual(extra.inspect_page('1002', good)['dropped'], 'missing preview')
        self.assertEqual(extra.inspect_page('1001', page('licenses/by/3.0', seconds=30.2))['dropped'], 'long')
        self.assertEqual(extra.inspect_page('1001', page('licenses/by/3.0', seconds=35), True)['sourceSeconds'], 35)
        self.assertIn('dropped', extra.inspect_page('1001', page('licenses/by-nc/3.0', seconds=35), True))
        self.assertIn('dropped', extra.inspect_page('1001', good.replace('cdn.freesound.org', 'example.net')))

    def test_creator_isolation_and_preference_for_missing_test_evidence(self):
        base = {s: Counter() for s in ('dev', 'test')}
        pool = [row(100, 'u', 'rare'), row(101, 'u', 'other'), row(102, 'v', 'other')]
        split = extra.divide(pool, base)
        self.assertEqual(split['test'], pool[:2])
        self.assertEqual(split['dev'], pool[2:])
        self.assertEqual(split, extra.divide(pool, base))
        base['test']['rare'] = 12
        self.assertIn(pool[0], extra.divide(pool, base)['dev'])

    def test_gaps_ignore_local_only_and_non_positive_reference_labels(self):
        counts = {'dev': {'oboe': 1}, 'test': {'jaw harp': 2}}
        refs = [{'split': 'test', 'labels': {'cat:oboe': 1}, 'localOnly': True},
                {'split': 'dev', 'labels': {'cat:oboe': 1, 'cat:jaw harp': 0}, 'localOnly': False},
                {'split': 'test', 'labels': {'cat:jaw harp': 1}, 'localOnly': False}]
        labels = set(extra.TERMS) | set(extra.CONTEXT)
        with patch.object(extra, 'load', side_effect=[counts, refs]), \
                patch.object(extra, 'vocabulary', return_value=({t: t for t in labels}, {})):
            existing, targets = extra.supports(Path('example'))
        self.assertEqual(existing, {'dev': Counter({'oboe': 2}), 'test': Counter({'jaw harp': 3})})
        self.assertIn('oboe', targets)

    def test_prioritize_diversity_and_skip_satisfied_tags(self):
        candidates = [row(i, str(i // 20), 'dev') for i in range(80)]
        picked = extra.select(candidates, Counter())
        self.assertEqual(len(picked), 12)
        self.assertEqual(max(Counter(r['artist'] for r in picked).values()), 3)
        self.assertEqual(len(extra.select(candidates[:20], Counter())), 4)
        self.assertFalse(extra.select(candidates, Counter(dev=12)))
        accepted = picked[:-2]
        replacements = extra.select(candidates, Counter(), {r['id'] for r in picked}, accepted)
        self.assertEqual(len(replacements), 2)
        self.assertTrue(all(r not in picked for r in replacements))

    def test_failed_downloads_and_pcm_duplicates_never_enter_scores(self):
        groups = {'dev': [row(1, 'a', 'duplicate'), row(2, 'b', 'same artist'), row(3, 'c', 'old')],
                  'test': [row(4, 'd', 'eligible')]}
        recordings = {'1': ('new', '100'), '2': ('distinct', '101'), '3': ('prior', '102'), '4': ('new', '101')}

        def collect(r, directory, excerpt=False):
            checksum, account = recordings[r['id']]
            return {**r, 'pcmSha256': checksum, 'account': account, 'bytes': 1}

        with tempfile.TemporaryDirectory() as temp, patch.object(extra, 'collect', side_effect=collect), \
                patch.object(extra, 'prior_pcm', return_value={'prior'}):
            work = Path(temp)
            (work / 'catalog-extra').mkdir()
            selected, omitted = extra.download(work, groups, groups, {s: Counter() for s in groups})
            self.assertEqual(selected['dev'], [])
            self.assertEqual([r['id'] for r in selected['test']], ['4'])
            self.assertEqual(omitted, {'1': 'duplicate', '2': 'account in other split', '3': 'duplicate'})

    def test_presence_only_and_audio_digest(self):
        with tempfile.TemporaryDirectory() as temp, patch('builtins.print'):
            folder = Path(temp)
            (folder / 'audio').mkdir()
            (folder / 'audio/8.flac').write_bytes(b'example')
            r = dict(row(8, 'artist2', 'choice'), username='Artist2', protected=True, seconds=1,
                     cropped=False, pcmSha256='new', sha256=extra.sha(b'example'), account='5',
                     licence='https://creativecommons.org/publicdomain/zero/1.0/',
                     preview='https://cdn.freesound.org/previews/0/8_5-hq.mp3')
            selected = {'dev': [], 'test': [r]}
            extra.save(folder, selected, {})
            item = json.loads((folder / 'test.json').read_text())['items'][0]
            self.assertEqual(item['artist'], 'freesound-user:artist2')
            self.assertEqual(item['labels'], {'cat:choice': 1})
            self.assertNotIn('title', item)
            with self.assertRaises(ValueError):
                extra.save(folder, {'dev': [], 'test': [{**r, 'licence': 'unavailable'}]}, {})
            (folder / 'audio/8.flac').write_bytes(b'other')
            with self.assertRaises(ValueError):
                extra.save(folder, selected, {})

    def test_crop_once_only_for_unsupported_labels(self):
        groups = {'dev': [], 'test': [row(1, 'a', 'covered'), row(2, 'b', 'covered'), row(3, 'c', 'rare'),
                                      row(4, 'd', 'rare'), row(5, 'e', 'other')]}

        def collect(r, directory, excerpt=False):
            if r['id'] != '1' and not excerpt:
                return {'dropped': 'long'}
            return {**r, 'pcmSha256': r['id'], 'account': r['artist'], 'bytes': 1, 'cropped': excerpt}

        with tempfile.TemporaryDirectory() as temp, patch.object(extra, 'collect', side_effect=collect), \
                patch.object(extra, 'prior_pcm', return_value=set()):
            work = Path(temp)
            (work / 'catalog-extra').mkdir()
            selected, dropped = extra.download(work, groups, groups, {'dev': Counter(), 'test': Counter(other=1)})
            self.assertEqual([(r['labels'], r['cropped']) for r in selected['test']],
                             [(['covered'], False), (['rare'], True)])
            self.assertEqual(Counter(dropped.values()), Counter(long=3))

    def test_cached_source_must_be_licensed_and_tied_to_the_same_public_clip(self):
        record = dict(preview='https://cdn.freesound.org/previews/1/1001_82-hq.mp3', account='82',
                      licence='https://creativecommons.org/publicdomain/zero/1.0/', sourceSeconds=31)
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            (folder / 'pages').mkdir()
            path = folder / 'pages/1001.json'
            extra.write(path, record)
            self.assertEqual(extra.lookup({'id': '1001'}, folder), {'dropped': 'long'})
            self.assertEqual(extra.lookup({'id': '1001'}, folder, True), record)
            for field, changed in [('licence', 'https://creativecommons.org/licenses/by-nc/4.0/'),
                                   ('account', '83'), ('preview', record['preview'].replace('1001', '1002'))]:
                extra.write(path, {**record, field: changed})
                with self.assertRaises(ValueError):
                    extra.lookup({'id': '1001'}, folder, True)

    def test_truncated_source_requires_a_complete_flagged_excerpt(self):
        with patch.object(extra, 'lookup', return_value={'sourceSeconds': 60}), \
                patch.object(extra, 'collect_one') as collect_one:
            collect_one.return_value = dict(seconds=29.95, cropped=False)
            self.assertEqual(extra.collect({'id': '7'}, Path(), True), {'dropped': 'incomplete'})
            collect_one.return_value = dict(seconds=30, cropped=False)
            self.assertTrue(extra.collect({'id': '7'}, Path(), True)['cropped'])
            collect_one.side_effect = ValueError('checksum mismatch')
            with self.assertRaises(ValueError):
                extra.collect({'id': '7'}, Path(), True)

    def test_site_failures_do_not_cache_a_deleted_recording(self):
        def response(args, **kwargs):
            Path(args[args.index('-o') + 1]).write_text('<h1>404 Not Found</h1><hr>nginx')
            return subprocess.CompletedProcess(args, 0, '404')

        with tempfile.TemporaryDirectory() as temp, patch.object(extra.time, 'sleep'), \
                patch.object(extra.subprocess, 'run', side_effect=response):
            directory = Path(temp)
            (directory / 'pages').mkdir()
            with self.assertRaises(OSError):
                extra.lookup({'id': '55', 'url': 'https://example.invalid'}, directory)
            self.assertFalse((directory / 'pages/55.json').exists())

    def test_an_unavailable_site_stops_queued_requests(self):
        jobs = [('test', row(i, str(i), 'rare')) for i in range(30)]
        with patch.object(extra, 'collect', side_effect=OSError('offline')) as request:
            with extra.ThreadPoolExecutor(max_workers=2) as pool, self.assertRaises(OSError):
                list(extra.collect_jobs(pool, Path(), jobs, False))
            self.assertLessEqual(request.call_count, 2)

    def test_first_pass_saves_licence_for_possible_excerpt(self):
        def response(args, **kwargs):
            Path(args[args.index('-o') + 1]).write_text(
                'https://creativecommons.org/licenses/by/4.0/ data-duration="50" '
                'https://cdn.freesound.org/previews/1/1001_82-hq.mp3')
            return subprocess.CompletedProcess(args, 0, '200')

        with tempfile.TemporaryDirectory() as temp, patch.object(extra.time, 'sleep'), \
                patch.object(extra.subprocess, 'run', side_effect=response) as request:
            directory = Path(temp)
            (directory / 'pages').mkdir()
            candidate = {'id': '1001', 'url': 'https://example.invalid'}
            self.assertEqual(extra.lookup(candidate, directory), {'dropped': 'long'})
            self.assertEqual(extra.lookup(candidate, directory, True)['sourceSeconds'], 50)
            request.assert_called_once()


if __name__ == '__main__':
    unittest.main()
