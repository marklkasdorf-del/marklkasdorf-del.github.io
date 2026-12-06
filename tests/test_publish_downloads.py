"""Safety checks for the opt-in release publisher; no GitHub calls."""
import importlib.util
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('publisher', Path(__file__).parents[1] / 'scripts/publish-downloads.py')
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


class PublisherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        (root / 'downloads').mkdir()
        (root / 'updates').mkdir()
        self.patch = patch.object(publisher, 'SITE', root)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        (root / 'downloads/Wave-1.5.0.dmg').write_bytes(b'signed-dmg-bytes')
        self.feed = root / 'updates/wave.xml'
        self.feed.write_text('<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><item><sparkle:shortVersionString>1.5.0</sparkle:shortVersionString><enclosure url="https://marklkasdorf-del.github.io/downloads/Wave-1.5.0.dmg" length="16"/></item></channel></rss>')
        self.html = '<a class="btn" data-app-download="wave" href="downloads/Wave-1.5.0.dmg" download data-dl>Download</a>'

    def test_plan_preserves_signed_inputs(self):
        before = self.feed.read_bytes()
        item = publisher.plan('wave', self.html)
        self.assertEqual(item['sha256'], hashlib.sha256(b'signed-dmg-bytes').hexdigest())
        self.assertEqual(self.feed.read_bytes(), before)
        self.assertEqual(item['tag'], 'wave-v1.5.0')

    def test_wrong_feed_size_rejected(self):
        self.feed.write_text(self.feed.read_text().replace('length="16"', 'length="17"'))
        with self.assertRaises(ValueError): publisher.plan('wave', self.html)

    def test_wrong_update_host_rejected(self):
        self.feed.write_text(self.feed.read_text().replace('marklkasdorf-del.github.io', 'other.example'))
        with self.assertRaises(ValueError): publisher.plan('wave', self.html)

    def test_duplicate_button_rejected(self):
        with self.assertRaises(ValueError): publisher.plan('wave', self.html + self.html)

    def test_existing_identical_asset_kept(self):
        item = publisher.plan('wave', self.html)
        asset = {'name': item['filename'], 'state': 'uploaded', 'size': item['bytes'], 'digest': 'sha256:' + item['sha256'], 'browser_download_url': item['url']}
        self.assertTrue(publisher.verify_asset({'assets': [asset]}, item))
        with patch.object(publisher, 'gh', side_effect=[type('Result', (), {'returncode': 0, 'stdout': '{"databaseId":123}'})(), type('Result', (), {'returncode': 0, 'stdout': __import__('json').dumps({'assets': [asset], 'draft': False})})()]) as command:
            self.assertEqual(publisher.publish(item, 'public-commit'), item['url'])
            self.assertEqual(command.call_count, 2)  # Read only: no reupload or count reset.

    def test_draft_release_is_read_by_id_before_upload_and_publish(self):
        import json
        item = publisher.plan('wave', self.html)
        asset = {'name': item['filename'], 'state': 'uploaded', 'size': item['bytes'], 'digest': 'sha256:' + item['sha256'], 'browser_download_url': item['url']}
        draft_asset = dict(asset, browser_download_url='https://github.com/' + publisher.REPO + '/releases/download/untagged-123/' + item['filename'])
        responses = ['{"databaseId":123}', '{"assets":[],"draft":true}', '', json.dumps({'assets':[draft_asset], 'draft':True}), '', json.dumps({'assets':[asset], 'draft':False})]
        with patch.object(publisher, 'gh', side_effect=[type('Result', (), {'returncode':0, 'stdout':r})() for r in responses]) as command:
            publisher.publish(item, 'public-commit')
            self.assertEqual(command.call_args_list[1].args, ('api', 'repos/' + publisher.REPO + '/releases/123'))
            self.assertEqual(command.call_args_list[-2].args[0:2], ('release', 'edit'))

    def test_changed_asset_never_clobbered(self):
        item = publisher.plan('wave', self.html)
        with self.assertRaises(ValueError):
            publisher.verify_asset({'assets': [{'name': item['filename'], 'state': 'uploaded', 'size': item['bytes'], 'digest': 'sha256:wrong'}]}, item)

    def test_button_rewrite_preserves_first_open_hook(self):
        import re
        item = publisher.plan('wave', self.html)
        updated = re.sub(item['pattern'], lambda m: m[1] + item['url'] + m[3], self.html)
        self.assertIn('download data-dl', updated)
        self.assertIn(item['url'], updated)


if __name__ == '__main__': unittest.main()
