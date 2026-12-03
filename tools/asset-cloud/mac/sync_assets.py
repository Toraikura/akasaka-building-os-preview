"""Copy verified, completed Drive assets to the private cloud delivery store.

The source and every original remain unchanged. Only a cloud-confirmed asset is
marked published locally. Requests contain the publisher credential in a header.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import time
from urllib.parse import urlencode

import httpx

PART = 8 * 1024 * 1024


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def atomic(path, value):
    temp = path.with_suffix(path.suffix + '.new')
    temp.write_text(json.dumps(value, ensure_ascii=False))
    os.chmod(temp, 0o600)
    os.replace(temp, path)


def digest(path):
    sha = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(PART), b''):
            sha.update(chunk)
    return sha.hexdigest()


def cloud_version(item: dict) -> str:
    fields = ('id', 'sha256', 'title', 'category', 'updated_at', 'status', 'social_name',
              'social_size', 'preview_name', 'width', 'height', 'naming_status', 'notice')
    content = json.dumps({key: item.get(key) for key in fields}, ensure_ascii=False,
                         sort_keys=True, separators=(',', ':')).encode()
    return hashlib.sha256(content).hexdigest()


def rows(path, sql):
    with sqlite3.connect(f'file:{path}?mode=ro', uri=True, timeout=30) as db:
        db.row_factory = sqlite3.Row
        return [dict(row) for row in db.execute(sql)]


class Publisher:
    def __init__(self, config):
        self.config = config
        self.state = Path(config['state'])
        self.root = Path(config['storage'])
        headers = {'Authorization': 'Bearer ' + config['token']}
        if config.get('site_bypass'):
            headers['OAI-Sites-Authorization'] = 'Bearer ' + config['site_bypass']
        self.client = httpx.Client(base_url=config['endpoint'], headers=headers,
                                   timeout=httpx.Timeout(90, connect=15), follow_redirects=False)

    def api(self, path, method='GET', **kwargs):
        # All mutations below are idempotent except creating multipart uploads.
        # Do not blindly retry an ambiguous create/complete operation.
        response = self.client.request(method, path, **kwargs)
        response.raise_for_status()
        return response.json()

    def source(self):
        result = rows(self.state / 'assets.sqlite3', "SELECT * FROM assets WHERE status='ready' ORDER BY created_at,id")
        return [{**item, 'source_version': cloud_version(item)} for item in result]

    def publish(self, asset):
        folder = self.root / asset['id']
        paths = {'original': folder / ('original' + asset['extension'])}
        for variant, column in [('social', 'social_name'), ('preview', 'preview_name')]:
            if asset[column]:
                paths[variant] = folder / asset[column]
        files = {}
        for variant, path in paths.items():
            actual = digest(path)
            if variant == 'original' and actual != asset['sha256']:
                raise ValueError('Original checksum changed: ' + asset['id'])
            files[variant] = {'size': path.stat().st_size, 'sha256': actual, 'extension': path.suffix}
        payload = {**asset, 'files': files}
        prepared = self.api('/internal/prepare', 'POST', json=payload)
        for variant in prepared['missing']:
            path, file = paths[variant], files[variant]
            query = urlencode({'asset': asset['id'], 'variant': variant,
                               'sha256': file['sha256'], 'extension': file['extension']})
            if file['size'] <= 32 * 1024 * 1024:
                self.api('/internal/object?' + query, 'PUT', content=path.read_bytes())
            else:
                self.multipart(path, query, file)
        published = self.api('/internal/publish', 'POST', json=payload)
        if published.get('source_version') != asset['source_version']:
            raise ValueError('Cloud version did not match')
        return asset['id'], {'updated_at': asset['updated_at'], 'source_version': asset['source_version'], 'sha256': asset['sha256'], 'published_at': stamp()}

    def multipart(self, path, query, file):
        record_path = self.state / ('cloud-multipart-' + file['sha256'] + '.json')
        if record_path.exists():
            record = json.loads(record_path.read_text())
        else:
            record = self.api('/internal/multipart?' + query, 'POST')
            record['parts'] = []
            atomic(record_path, record)
        offset = len(record['parts']) * PART
        with path.open('rb') as stream:
            stream.seek(offset)
            while True:
                chunk = stream.read(PART)
                if not chunk:
                    break
                number = len(record['parts']) + 1
                part_query = query + '&' + urlencode({'uploadId': record['uploadId'], 'partNumber': number})
                part = self.api('/internal/part?' + part_query, 'PUT', content=chunk,
                                headers={'Upload-Checksum': hashlib.sha256(chunk).hexdigest()})
                record['parts'].append(part)
                atomic(record_path, record)
        complete = self.api('/internal/complete?' + query, 'POST', json=record)
        if complete['size'] != file['size']:
            raise ValueError('Multipart length did not match')
        record_path.unlink(missing_ok=True)

    def run(self):
        status_path = self.state / 'cloud-sync-status.json'
        status = json.loads(status_path.read_text()) if status_path.exists() else {'items': {}}
        status.update(running=True, last_attempt_at=stamp(), error='')
        atomic(status_path, status)
        accounts = rows(Path(self.config['staff_database']), 'SELECT id,username,display_name,pin_hash,active,role FROM staff_accounts ORDER BY id')
        if self.config.get('gallery_account'):
            accounts.append(self.config['gallery_account'])
        self.api('/internal/staff', 'POST', json={'accounts': accounts})
        remote = {row['id']: row['source_version'] for row in self.api('/internal/inventory')['items']}
        source = self.source()
        todo = [row for row in source if remote.get(row['id']) != row['source_version']]
        for item in source:
            if remote.get(item['id']) == item['source_version']:
                status['items'][item['id']] = {'updated_at': item['updated_at'], 'source_version': item['source_version'], 'sha256': item['sha256'], 'published_at': stamp()}
        status['pending'] = len(todo)
        atomic(status_path, status)
        errors = []
        with ThreadPoolExecutor(max_workers=3) as pool:
            futures = {pool.submit(self.publish, item): item for item in todo}
            for future in as_completed(futures):
                try:
                    identifier, result = future.result()
                    status['items'][identifier] = result
                    status['pending'] -= 1
                    status['last_success_at'] = stamp()
                    print('Cloud saved', len(status['items']), '/', len(source), flush=True)
                except Exception as error:
                    errors.append(type(error).__name__)
                    print('Cloud sync deferred', futures[future]['id'], type(error).__name__, flush=True)
                atomic(status_path, status)
        status.update(running=False, last_finished_at=stamp(), error='同期できていない素材があります。Macを起動したままお待ちください。' if errors else '')
        if not errors:
            status['last_success_at'] = stamp()
        atomic(status_path, status)
        return not errors


def main():
    config_path = Path(sys.argv[1])
    config = json.loads(config_path.read_text())
    lock = (Path(config['state']) / 'cloud-sync.lock').open('a')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return 0
    publisher = Publisher(config)
    try:
        return 0 if publisher.run() else 1
    except Exception as error:
        path = Path(config['state']) / 'cloud-sync-status.json'
        status = json.loads(path.read_text()) if path.exists() else {'items': {}}
        status.update(running=False, error='クラウドへの同期を再試行します。Macを起動したままお待ちください。', last_attempt_at=stamp())
        atomic(path, status)
        print('Cloud sync deferred:', type(error).__name__, flush=True)
        return 1
    finally:
        publisher.client.close()
        lock.close()


if __name__ == '__main__':
    raise SystemExit(main())
