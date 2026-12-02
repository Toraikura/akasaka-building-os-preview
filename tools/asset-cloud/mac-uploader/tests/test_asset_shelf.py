"""Isolated, synthetic acceptance checks. No real business files or paid API calls."""
from io import BytesIO
import hashlib
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from PIL import Image

from app import assets


class ShelfTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / 'drive').mkdir()
        self.env = patch.dict(os.environ, {'CHILL_ASSET_STORAGE_DIR': str(self.root / 'drive' / 'files'),
                                           'CHILL_ASSET_AI_KEY': '', 'CHILL_ASSET_AI_KEY_FILE': ''})
        self.env.start()
        self.settings = SimpleNamespace(storage_dir=self.root / 'state')
        self.store = assets.get_store(self.settings)

    def tearDown(self):
        self.store.stop_worker()
        self.env.stop()
        self.temp.cleanup()

    def upload(self, data, name='IMG_1001.jpg', category=''):
        identifier = str(uuid4())
        self.store.start(assets.StartUpload(id=identifier, filename=name, size=len(data), category=category), 'tester')
        for offset in range(0, len(data), assets.CHUNK_BYTES):
            chunk = data[offset:offset + assets.CHUNK_BYTES]
            self.store.chunk(identifier, 'tester', offset, chunk, hashlib.sha256(chunk).hexdigest())
        return self.store.complete(identifier, 'tester')

    def jpeg(self, color, size=(600, 400)):
        out = BytesIO()
        Image.new('RGB', size, color).save(out, 'JPEG', quality=90)
        return out.getvalue()

    def test_original_bytes_resume_replay_and_duplicate(self):
        payload = (b'Label designer original\x00\xff\x01' * 200_000) + b'end'
        identifier = str(uuid4())
        data = assets.StartUpload(id=identifier, filename='SAT_ラベル.ai', size=len(payload))
        self.store.start(data, 'tester')
        first = payload[:assets.CHUNK_BYTES]
        digest = hashlib.sha256(first).hexdigest()
        accepted = self.store.chunk(identifier, 'tester', 0, first, digest)
        self.assertEqual(self.store.chunk(identifier, 'tester', 0, first, digest), accepted)
        self.assertEqual(self.store.start(data, 'tester')['offset'], len(first))
        last = payload[len(first):]
        with self.assertRaises(HTTPException):
            self.store.chunk(identifier, 'tester', len(first), last, '0' * 64)
        self.store.chunk(identifier, 'tester', len(first), last, hashlib.sha256(last).hexdigest())
        item = self.store.complete(identifier, 'tester')['asset']
        self.assertEqual((self.store.folder(item['id']) / 'original.ai').read_bytes(), payload)
        self.assertEqual(self.store.complete(identifier, 'tester')['asset']['id'], item['id'])
        duplicate = self.upload(payload, 'label-copy.ai')
        self.assertTrue(duplicate['duplicate'])
        self.assertEqual(duplicate['asset']['id'], item['id'])
        self.assertEqual(self.store.list('', '', 0)['count'], 1)

    def test_photo_orientation_size_metadata_and_original(self):
        image = Image.effect_noise((3200, 2000), 80).convert('RGB')
        exif = Image.Exif()
        exif[274] = 6
        exif[315] = 'synthetic metadata'
        output = BytesIO()
        image.save(output, 'JPEG', quality=100, exif=exif)
        original = output.getvalue()
        item = self.upload(original)['asset']
        with patch.object(assets, 'recognize_image', return_value={'name': 'おでん', 'category': '料理'}):
            self.store.process(item['id'])
        item = self.store.get(item['id'])
        self.assertEqual(item['title'], 'おでん')
        self.assertEqual(item['category'], '料理')
        self.assertEqual(item['width'], 2000)
        self.assertEqual(item['height'], 3200)
        self.assertLessEqual(item['social_size'], assets.SOCIAL_BYTES)
        self.assertLess(item['social_size'], len(original))
        with Image.open(self.store.folder(item['id']) / item['social_name']) as photo:
            self.assertEqual(photo.size, (1280, 2048))
            self.assertFalse(photo.getexif())
        self.assertEqual(file_sha(self.store.folder(item['id']) / 'original.jpg'), hashlib.sha256(original).hexdigest())

    def test_transparent_logo_retains_alpha(self):
        image = Image.new('RGBA', (1200, 600), (10, 180, 60, 0))
        image.paste((20, 50, 30, 255), (200, 100, 1000, 500))
        out = BytesIO()
        image.save(out, 'PNG')
        item = self.upload(out.getvalue(), 'ChillLabo_logo.png')['asset']
        self.store.process(item['id'])
        item = self.store.get(item['id'])
        self.assertEqual(item['social_name'], 'social.png')
        self.assertEqual(item['category'], 'ロゴ')
        with Image.open(self.store.folder(item['id']) / item['social_name']) as photo:
            self.assertEqual(photo.mode, 'RGBA')
            self.assertEqual(photo.getpixel((0, 0))[3], 0)
            self.assertEqual(photo.getpixel((300, 300))[3], 255)

    def test_ai_names_are_numbered_and_manual_edits_win(self):
        one = self.upload(self.jpeg('red'), 'IMG_0001.jpg')['asset']
        two = self.upload(self.jpeg('blue'), 'DSC_0002.jpg')['asset']
        with patch.object(assets, 'recognize_image', return_value={'name': '店内', 'category': '店内'}):
            self.store.process(one['id'])
            self.store.process(two['id'])
        self.assertEqual(self.store.get(one['id'])['title'], '店内1')
        self.assertEqual(self.store.get(two['id'])['title'], '店内2')
        three = self.upload(self.jpeg('green'), 'DSC_0003.jpg')['asset']
        def recognize(*_):
            self.store.edit(three['id'], assets.EditAsset(title='カウンター席', category='店内'))
            return {'name': 'おでん', 'category': '料理'}
        with patch.object(assets, 'recognize_image', side_effect=recognize):
            self.store.process(three['id'])
        self.assertEqual(self.store.get(three['id'])['title'], 'カウンター席')
        self.assertEqual(self.store.get(three['id'])['category'], '店内')

    def test_camera_p_filename_is_named_and_authored_names_are_preserved(self):
        self.assertFalse(assets.named_file('P1932369.jpg'))
        self.assertFalse(assets.named_file('p1932369.JPG'))
        self.assertFalse(assets.named_file('P1932407-2.jpg'))
        self.assertTrue(assets.named_file('P2024.pdf'))
        self.assertTrue(assets.named_file('しめ鯖.jpg'))
        automatic = self.upload(self.jpeg('purple'), 'P1932369.jpg')['asset']
        edited = self.upload(self.jpeg('yellow'), 'P1932368.jpg')['asset']
        self.store.edit(edited['id'], assets.EditAsset(title='テーブル席', category='店内'))
        with patch.object(assets, 'recognize_image', return_value={'name': 'おでん', 'category': '料理'}) as recognize:
            self.store.process(automatic['id'])
            self.store.process(edited['id'])
        self.assertEqual(recognize.call_count, 1)
        self.assertEqual(self.store.get(automatic['id'])['title'], 'おでん')
        self.assertEqual(self.store.get(edited['id'])['title'], 'テーブル席')

    def test_ai_failure_keeps_saved_original_and_social(self):
        item = self.upload(self.jpeg('orange'))['asset']
        with patch.object(assets, 'recognize_image', return_value=None):
            self.store.process(item['id'])
        item = self.store.get(item['id'])
        self.assertEqual(item['status'], 'ready')
        self.assertEqual(item['naming_status'], 'unavailable')
        self.assertTrue(item['social_name'])
        self.assertTrue((self.store.folder(item['id']) / 'original.jpg').is_file())

    def test_unknown_format_and_rename_preserve_exact_original(self):
        payload = b'%!PS Adobe EPS label \x00\x01\xff final original'
        item = self.upload(payload, '日本酒ラベル_入稿.eps')['asset']
        self.store.process(item['id'])
        updated = self.store.edit(item['id'], assets.EditAsset(title='浦里ラベル 最終', category='ラベル'))
        self.assertIsNone(updated['social_name'])
        self.assertEqual((self.store.folder(item['id']) / 'original.eps').read_bytes(), payload)
        manifest = json.loads((self.store.folder(item['id']) / 'asset.json').read_text())
        self.assertEqual(manifest['title'], '浦里ラベル 最終')
        self.assertEqual(self.store.list('浦里', 'ラベル', 0)['total'], 1)

    def test_authenticated_api_upload_and_download_safety(self):
        app = FastAPI()
        app.state.settings = self.settings
        def current(request: Request):
            if request.cookies.get('testsession') != 'yes':
                raise HTTPException(401)
            return {'id': 'tester'}
        def write(request: Request):
            user = current(request)
            if request.headers.get('X-Staff-CSRF') != 'test-csrf':
                raise HTTPException(403)
            return user
        app.include_router(assets.create_router(current, write))
        with TestClient(app) as client:
            self.assertEqual(client.get(assets.PREFIX + '/').status_code, 200)
            self.assertEqual(client.get(assets.PREFIX + '/api/items').status_code, 401)
            client.cookies.set('testsession', 'yes')
            self.assertEqual(client.post(assets.PREFIX + '/api/uploads', json={}).status_code, 403)
            payload = b'<svg onload="alert(1)"></svg>'
            item = self.upload(payload, '../../dangerous.svg')['asset']
            response = client.get(assets.PREFIX + '/api/items/' + item['id'] + '/original')
            self.assertEqual(response.content, payload)
            self.assertIn('attachment', response.headers['content-disposition'])
            self.assertIn('sandbox allow-downloads', response.headers['content-security-policy'])
            self.assertEqual(response.headers['content-type'], 'application/octet-stream')
            self.assertNotIn('../', item['original_name'])
            client.cookies.clear()
            self.assertEqual(client.get(assets.PREFIX + '/api/items/' + item['id'] + '/original').status_code, 401)

    def test_other_staff_cannot_overwrite_upload(self):
        identifier = str(uuid4())
        data = assets.StartUpload(id=identifier, filename='label.zip', size=3)
        self.store.start(data, 'owner-a')
        with self.assertRaises(HTTPException) as caught:
            self.store.start(data, 'owner-b')
        self.assertEqual(caught.exception.status_code, 409)
        with self.assertRaises(HTTPException):
            self.store.chunk(identifier, 'owner-b', 0, b'zip', hashlib.sha256(b'zip').hexdigest())


def file_sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


if __name__ == '__main__':
    unittest.main(verbosity=2)
