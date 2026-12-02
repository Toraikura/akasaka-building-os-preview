from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import json
import unittest
from unittest.mock import patch
from uuid import uuid4

from app.assets import AssetStore, AssetPaths, StartUpload, EditAsset, cloud_version


class CloudReadyTest(unittest.TestCase):
    def test_only_cloud_confirmed_current_version_is_ready(self):
        with TemporaryDirectory() as directory, patch.dict('os.environ', {'CHILL_ASSET_CLOUD_URL': 'https://gallery.example'}):
            root = Path(directory)
            store = AssetStore(AssetPaths(root / 'state', root / 'files'))
            content = b'original label data'
            identifier = str(uuid4())
            store.start(StartUpload(id=identifier, filename='label.eps', size=len(content)), 'owner')
            store.chunk(identifier, 'owner', 0, content, hashlib.sha256(content).hexdigest())
            item = store.complete(identifier, 'owner')['asset']
            store.process(item['id'])
            item = store.get(item['id'])
            self.assertEqual(store.list('', '', 0)['cloud']['pending'], 1)
            (root / 'state/cloud-sync-status.json').write_text(json.dumps({'items': {item['id']: {'source_version': cloud_version(item), 'sha256': item['sha256']}}}))
            self.assertEqual(store.list('', '', 0)['cloud']['pending'], 0)
            with patch('app.assets.stamp', return_value=item['updated_at']):
                store.edit(item['id'], EditAsset(title='Updated label', category='ラベル'))
            self.assertEqual(store.list('', '', 0)['cloud']['pending'], 1)


if __name__ == '__main__':
    unittest.main()
