"""Tests for the separate comparison with gated training licenses."""
from collections import Counter
from pathlib import Path
import unittest

from catalog_listen import SEPARATE, SETS, load
from cymbal_panel import SOURCE, eligible


class CymbalPanel(unittest.TestCase):
    def test_only_single_class_training_examples(self):
        self.assertTrue(eligible({'Percussion', 'Hi-hat', 'Cymbal'}))
        self.assertTrue(eligible({'Crash_cymbal', 'Cymbal'}))
        for labels in ({'Cymbal'}, {'Hi-hat', 'Crash_cymbal'}, {'Drum_kit', 'Hi-hat'},
                       {'Snare_drum', 'Hi-hat'}, {'Crash_cymbal', 'Bass_drum'}):
            self.assertFalse(eligible(labels))

    def test_separate_development_and_listening_data(self):
        kits = load(Path(__file__).with_name('cymbal-sources.json'), SOURCE)
        counts, seen = Counter(), set()
        self.assertEqual(SEPARATE['metal-test'], ('metal', 'test'))
        self.assertNotIn('metal-test', SETS)
        for kit in kits:
            split = kit['split']
            self.assertIn(split, ['valid', 'test'])
            if split == 'test':
                self.assertTrue(kit['license'].startswith('CC-BY-SA-'))
            else:
                self.assertIn(kit['license'], ['CC0-1.0', 'CC-BY-3.0'])
            if 'repo' in kit:
                self.assertIn(kit['revision'], kit['licenseSourceUrl'])
            for drum, key, *fields in kit['takes']:
                self.assertNotIn(key, seen)
                seen.add(key)
                self.assertIn(drum, ['cymbal', 'crash cymbal', 'ride cymbal', 'splash cymbal', 'hi-hat'])
                if 'repo' in kit:
                    self.assertRegex(key, r'^[a-f0-9]{40}$')
                    self.assertFalse(fields)
                else:
                    account, size, checksum = fields
                    self.assertTrue(key.isdigit() and account.isdigit())
                    self.assertTrue(0 < size <= 1_000_000)
                    self.assertRegex(checksum, r'^[a-f0-9]{64}$')
                counts[split, drum == 'hi-hat'] += 1
        self.assertEqual(counts, {('test', True): 78, ('test', False): 78,
                                  ('valid', True): 48, ('valid', False): 61})
