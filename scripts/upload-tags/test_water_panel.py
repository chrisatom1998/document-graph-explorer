"""Keep the independent short-recording comparison separate and licensed."""
import unittest

from catalog_listen import SEPARATE, SETS
from water_panel import GROUPS, TAGS, page_info


class WaterPanel(unittest.TestCase):
    def test_single_target_and_unique_controls(self):
        self.assertNotIn('water-test', SETS)
        self.assertEqual(SEPARATE['water-test'], ('water', 'test'))
        self.assertEqual(TAGS, ['water ambience'])
        keys = [k for _, rows in GROUPS.values() for k in rows]
        self.assertEqual(len(keys), 51)
        self.assertEqual(len(set(keys)), 51)
        self.assertEqual(sum(y * len(rows) for y, rows in GROUPS.values()), 21)
        self.assertEqual({k for k, (y, _) in GROUPS.items() if y == 1}, {'splash', 'flow', 'drop'})

    def test_require_intact_preview_with_matching_account_and_license(self):
        url = 'https://freesound.org/people/recordist/sounds/654321/'
        page = """<a href="/people/recordist/sounds/654321/" data-user-id="888" data-sound-id="654321"
                  data-duration="2.25" data-title="Drops &amp; splashes">Public recording</a>
                  https://cdn.freesound.org/previews/654/654321_888-hq.mp3
                  https://creativecommons.org/licenses/by/4.0/"""
        record = page_info('654321', url, page)
        self.assertEqual(record['title'], 'Drops & splashes')
        self.assertEqual(record['sourceSeconds'], 2.25)
        for old, new in [('2.25', '2.25001'), ('licenses/by/', 'licenses/by-nc/'),
                         ('data-user-id="888"', 'data-user-id="222"'), ('654321_888', '654320_888'),
                         ('data-sound-id="654321"', 'data-sound-id="111111"')]:
            with self.assertRaises(ValueError):
                page_info('654321', url, page.replace(old, new))
