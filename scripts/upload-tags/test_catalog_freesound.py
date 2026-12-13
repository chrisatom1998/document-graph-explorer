"""Offline tests of uploader exclusion, split, selection, deduplication and sparse truth."""
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import catalog_freesound as fs


def example(key=17288, name='Artist2', **kwargs):
    return {**dict(freesoundId=key, username=name, title='A title', tags='shout,ignore-me,',
                   licence='https://creativecommons.org/licenses/by/4.0/', split='heldout',
                   url='https://freesound.org/example/', labels=['vocal breath'],
                   preview=f'https://cdn.freesound.org/previews/{key // 1000}/{key}_123-hq.mp3'), **kwargs}


def sample(number, author, *tags, guarded=False):
    return dict(id=str(number), artist=author, labels=list(tags), protected=guarded)


def pool(rows, **kwargs):
    return fs.candidates(rows, kwargs.get('ids', set()), kwargs.get('users', set()),
                         {'vocal breath': 'breath', 'echoing': 'reverberant'}, {'shout': 'vocal shout'})


class TestFreesoundCatalog(unittest.TestCase):
    def test_resume_validates_file_and_pcm_even_if_cached(self):
        [row] = pool([example()])
        with tempfile.TemporaryDirectory() as raw, patch('subprocess.run') as run, \
                patch.dict(sys.modules, {'soundfile': SimpleNamespace(read=lambda *a, **kw: (None, 8000))}):
            directory = Path(raw)
            (directory / 'records').mkdir()
            (directory / 'audio').mkdir()
            target = directory / 'audio' / (row['id'] + '.flac')
            target.write_bytes(b'changed')
            fs.write(directory / 'records' / (row['id'] + '.json'),
                     {'sha256': fs.sha(b'original'), 'prefixSha256': 'expected'})
            with self.assertRaisesRegex(ValueError, 'Changed FLAC'):
                fs.collect_one(row, directory)
            target.write_bytes(b'original')
            with self.assertRaisesRegex(ValueError, 'changed PCM'):
                fs.collect_one(row, directory)
            run.assert_not_called()

    def test_gone_previews_are_recorded_but_transient_failures_are_not_dropped(self):
        [row] = pool([example()])
        with tempfile.TemporaryDirectory() as raw, patch('subprocess.run') as run, \
                patch('shutil.disk_usage', return_value=SimpleNamespace(free=3_000_000_000)):
            directory = Path(raw)
            (directory / 'records').mkdir()
            run.return_value = SimpleNamespace(stdout='503', returncode=0, stderr='')
            with self.assertRaises(OSError):
                fs.collect_one(row, directory)
            run.return_value = SimpleNamespace(stdout='404', returncode=0)
            self.assertEqual(fs.collect_one(row, directory), {'dropped': '404'})
            self.assertEqual(fs.collect_one(row, directory), {'dropped': '404'})
            self.assertEqual(run.call_count, 2)
            self.assertIn('--range', run.call_args.args[0])

    def test_fails_closed_on_incomplete_prefix(self):
        with patch('subprocess.run', return_value=SimpleNamespace(stdout='206', returncode=0)), \
                patch('shutil.disk_usage', return_value=SimpleNamespace(free=3_000_000_000)), \
                tempfile.TemporaryDirectory() as raw:
            def short(path):
                path.write_bytes(b'x' * fs.PREFIX)
                return b'\x01\x00' * fs.RATE, False
            with patch.object(fs, 'read_pcm', side_effect=short), self.assertRaisesRegex(ValueError, 'Incomplete'):
                fs.collect_one(pool([example()])[0], Path(raw))

    def test_eligibility_and_historical_tiers(self):
        self.assertTrue(fs.eligible(example()))
        self.assertTrue(fs.protected('Artist2'))
        self.assertFalse(fs.protected('Artist0'))
        self.assertTrue(fs.eligible(example(licence='http://creativecommons.org/publicdomain/zero/1.0/')))
        self.assertTrue(fs.eligible(example(licence='https://creativecommons.org/licenses/by/3.0')))
        for invalid in ('https://creativecommons.org/licenses/by-nc/4.0/',
                        'https://creativecommons.org/licenses/by-sa/4.0/',
                        'https://creativecommons.org.impostor.test/licenses/by/3.0/'):
            self.assertFalse(fs.eligible(example(licence=invalid)))
        self.assertFalse(fs.eligible(example(name='Artist1')))  # uploader hash is not held out
        self.assertFalse(fs.eligible(example(split='train')))

    def test_uploader_and_id_exclusions(self):
        self.assertEqual([], pool([example()], ids={'17288'}))
        self.assertEqual([], pool([example()], users={'artist2'}))
        self.assertEqual([], pool([example(tags='shouted,', labels=[])]))
        with self.assertRaises(ValueError):
            pool([example(preview='https://other.test/17288_123-hq.mp3')])

    def test_duplicates_merge_provenance_not_absences(self):
        first = example()
        second = example(labels=['echoing'])
        [combined] = pool([first, second])
        self.assertEqual(combined['inherited'], ['breath', 'reverberant'])
        self.assertEqual(combined['exact'], ['vocal shout'])
        self.assertEqual(combined['labels'], ['breath', 'reverberant', 'vocal shout'])
        with self.assertRaises(ValueError):
            pool([first, example(name='Artist0')])

    def test_alias_screen_does_not_change_the_sampling_plan(self):
        unclear = ['plucked', 'snare roll', 'synth arpeggio', 'vocal ad-lib', 'vocal hum']
        candidate = dict(labels=unclear + ['piano'], exact=unclear, inherited=['piano'])
        screened = fs.annotate(candidate)
        self.assertEqual(screened['labels'], ['piano'])
        self.assertEqual(candidate['labels'], unclear + ['piano'])
        sources = ['synthesizer', 'snare', 'voice']
        supported = fs.annotate(dict(candidate, labels=unclear + sources, inherited=sources))
        self.assertEqual(supported['labels'], sorted(unclear[1:] + sources))
        with self.assertRaisesRegex(ValueError, 'No supported annotation'):
            fs.annotate(dict(candidate, inherited=[]))

    def test_split_and_selection_are_reproducible_and_grouped(self):
        rows = [sample(i, str(i // 2), 'frequent', *(['rare'] if i < 4 else [])) for i in range(44)]
        a = fs.divide(rows)
        b = fs.divide(list(reversed(rows)))
        self.assertFalse({r['artist'] for r in a['dev']} & {r['artist'] for r in a['test']})
        for split in fs.SPLITS:
            batch = fs.select(a[split])
            self.assertEqual(batch, fs.select(b[split]))
            self.assertTrue(any('rare' in r['labels'] for r in batch))
            self.assertEqual(len(batch), len({r['id'] for r in batch}))

    def test_prioritize_protected_and_diverse_uploaders(self):
        rows = [sample(i, str(i // 2), 'voice', guarded=i < 20) for i in range(30)]
        selected = fs.select(rows)
        self.assertTrue(all(r['protected'] for r in selected))
        self.assertEqual(len(selected), fs.PER_TAG)
        self.assertEqual(len({r['artist'] for r in selected}), 10)
        retained = selected[1:]
        remaining = {r['id'] for r in rows if r not in selected}
        replacement = fs.select(rows, remaining, retained)
        self.assertEqual(replacement[:-1], retained)
        self.assertNotIn(selected[0], replacement)

    def test_cross_cohort_audit_checks_accounts_names_ids_pcm_and_manifest(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(fs, 'prior_pcm', side_effect=lambda _: set()):
            work = Path(folder)

            def save_fixture(source, n, **overrides):
                path = work / ('catalog-' + source)
                path.mkdir(exist_ok=True)
                row = dict(sample(n, str(n), 'test'), seconds=1, sha256='a', pcmSha256='pcm-' + str(n),
                           cropped=False, preview=f'https://cdn.freesound.org/previews/0/{n}_{n}-hq.mp3')
                row.update(overrides)
                data = {'dev': [row], 'test': []}
                fs.write(path / 'provenance.json', dict(items=data, resultSha256=fs.digest(data)))
                for split, rows in data.items():
                    fs.write(path / (split + '.json'), dict(items=list(map(fs.item, rows))))

            save_fixture('freesound', 1)
            save_fixture('extra', 2)
            self.assertEqual(fs.check_extra(work)['extra']['dev']['account'], 1)
            for key, overlap in [('artist', {'artist': '1'}), ('pcmSha256', {'pcmSha256': 'pcm-1'}),
                                 ('account', {'preview': 'https://cdn.freesound.org/previews/0/2_1-hq.mp3'}),
                                 ('id', {'id': '1', 'preview': 'https://cdn.freesound.org/previews/0/1_2-hq.mp3'})]:
                save_fixture('extra', 2, **overlap)
                with self.assertRaisesRegex(ValueError, 'Shared ' + key):
                    fs.check_extra(work)
            fs.write(work / 'catalog-extra/dev.json', {'items': []})
            with self.assertRaisesRegex(ValueError, 'Manifest'):
                fs.check_extra(work)

    def test_pcm_duplicates_and_removed_files_never_enter_test(self):
        groups = {'dev': [sample(0, 'a', 'one')], 'test': [sample(i, str(i), 'two') for i in range(1, 5)]}
        audio = {'0': 'same', '1': 'same', '2': 'previous', '4': 'ok'}

        def fetch(row, folder):
            if row['id'] == '3':
                return dict(dropped='404')
            return dict(pcmSha256=audio[row['id']], sha256='hash', seconds=.5, cropped=False)

        with tempfile.TemporaryDirectory() as folder, patch.object(fs, 'prior_pcm', return_value={'previous'}), \
                patch.object(fs, 'collect_one', side_effect=fetch):
            directory = Path(folder) / 'catalog-freesound'
            directory.mkdir()
            chosen, omitted = fs.download(Path(folder), groups, groups)
            self.assertEqual({'1': 'duplicate', '2': 'duplicate', '3': '404'}, omitted)
            self.assertEqual([r['id'] for r in chosen['test']], ['4'])
            fs.save(directory, chosen, omitted)
            test = json.loads((directory / 'test.json').read_text())
            self.assertEqual(test['tags'], ['one', 'two'])
            self.assertEqual(test['items'][0]['labels'], {'cat:two': 1})
            self.assertEqual(test['items'][0]['id'], 'freesound:4')
            coverage = json.loads((directory / 'coverage.json').read_text())
            self.assertEqual(coverage['splits']['test']['byLabel']['two']['artists'], 1)
            self.assertNotIn('items', coverage)
            with self.assertRaisesRegex(ValueError, 'Shared uploader'):
                fs.save(directory, {'dev': chosen['dev'], 'test': chosen['dev']}, {})


if __name__ == '__main__':
    unittest.main()
