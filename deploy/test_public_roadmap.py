"""Public roadmap byte comparison tests. No network access."""
from hashlib import sha256
import unittest
from unittest.mock import patch

import check_public_roadmap as public
import test_release_set as fixtures


class PublicRoadmapTests(unittest.TestCase):
    def setUp(self):
        f = fixtures.ReleaseTests()
        self.addCleanup(f.doCleanups)
        f.setUp()
        self.f = f
        self.calls = []
        self.files = {public.route(p.relative_to(f.stage/'site').as_posix()): p.read_bytes()
                      for p in (f.stage/'site').rglob('*') if p.is_file()}

    def observe(self, digest=None):
        def fetch(path, mime, size):
            self.calls.append(path)
            return self.files[path]
        with patch.object(public, 'fetch', fetch):
            return public.observe(self.f.stage, self.f.manifest, digest or self.f.digest)

    def test_exact_metadata_chunks_social_image_and_second_read(self):
        result = self.observe()
        self.assertEqual(self.calls[0], '/roadmap')
        self.assertEqual(self.calls[-1], '/roadmap')
        expected = {'/', '/roadmap', '/release.json', '/build-info.json', '/sitemap.xml',
                    '/og/card.png', '/assets/index-new.js', '/assets/Roadmap-new.js',
                    '/assets/Roadmap-new.css', '/assets/roadmap-data.js'}
        self.assertEqual(set(self.calls), expected)
        self.assertEqual(result['files'], {path:sha256(self.files[path]).hexdigest()
                                           for path in expected})
        self.assertEqual(result['inventory'], self.f.digest)
        self.assertEqual(result['source'], self.f.pins)

    def test_mixed_asset_or_generic_home_shell_is_refused(self):
        for path in ['/roadmap','/assets/roadmap-data.js','/assets/index-new.js',
                     '/assets/Roadmap-new.css','/og/card.png','/sitemap.xml',
                     '/release.json','/build-info.json']:
            with self.subTest(path=path), patch.dict(self.files, {path:self.files['/']}):
                with self.assertRaisesRegex(ValueError, 'different'):
                    self.observe()

    def test_changed_during_receipt(self):
        def fetch(path, mime, size):
            self.calls.append(path)
            return b'changed' if self.calls.count('/roadmap')>1 else self.files[path]
        with patch.object(public, 'fetch', fetch), self.assertRaisesRegex(ValueError, 'different'):
            public.observe(self.f.stage, self.f.manifest, self.f.digest)

    def test_stage_drift_or_wrong_inventory_refuses_before_contact(self):
        with self.assertRaises(ValueError):
            self.observe('f'*64)
        (self.f.stage/'site/assets/roadmap-data.js').write_bytes(b'changed')
        with self.assertRaises(ValueError):
            self.observe()
        self.assertFalse(self.calls)

    def test_only_direct_https_with_correct_type_and_finite_body(self):
        for status, kind, encoding, accepted in [
                (302, 'text/html', None, False), (404, 'text/html', None, False),
                (200, 'text/plain', None, False), (200, 'text/html', 'gzip', False),
                (200, 'text/html; charset=utf-8', None, True)]:
            with self.subTest(status=status, kind=kind), patch.object(public.http.client, 'HTTPSConnection') as conn:
                client = conn.return_value
                response = client.getresponse.return_value
                response.status = status
                response.getheader.side_effect = {'content-type':kind, 'content-encoding':encoding}.get
                response.read.return_value = b'123'
                if accepted:
                    self.assertEqual(public.fetch('/roadmap', ('text/html',), 3), b'123')
                    response.read.assert_called_once_with(4)
                else:
                    with self.assertRaises(ValueError):
                        public.fetch('/roadmap', ('text/html',), 3)
                    response.read.assert_not_called()
                conn.assert_called_once_with('covex.studio', timeout=12)
                self.assertEqual(client.request.call_args.args, ('GET','/roadmap'))
                client.close.assert_called_once()

    def test_rejects_non_asset_paths_in_shell_before_get(self):
        index = self.f.stage/'site/roadmap/index.html'
        data = index.read_text()
        for value in ('//other.example/chunk.js','/api/status','/assets/../file.js',
                      '/assets/name.js?test=1','https://covex.studio/assets/main.js'):
            index.write_text(data+f'<script src="{value}"></script>')
            with self.subTest(value=value), self.assertRaises(ValueError):
                public.paths(self.f.stage/'site', public.gate.inventory(self.f.stage))


if __name__ == '__main__':
    unittest.main()
