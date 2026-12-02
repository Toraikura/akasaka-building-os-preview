"""Requeue previously skipped camera P-number names; authored names are preserved.

Usage: queue_camera_names.py /absolute/assets.sqlite3 [--apply]
The worker performs the already-configured naming operation after this transaction.
"""
from datetime import datetime, timezone
from pathlib import Path
import re
import sqlite3
import sys


def eligible(row):
    stem = Path(row['original_name']).stem
    return (row['naming_status'] == 'filename' and row['status'] == 'ready'
            and row['name_manual'] == 1 and row['title'] == stem
            and re.fullmatch(r'(?i)p\d{6,}(?:[-_]\d+| ?\(\d+\))?', stem) is not None)


def main():
    path = Path(sys.argv[1])
    if not path.is_file():
        raise SystemExit('Existing asset database required.')
    with sqlite3.connect(path, timeout=30) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN IMMEDIATE')
        items = [row for row in db.execute('SELECT * FROM assets') if eligible(row)]
        print('Eligible camera names:', len(items))
        if '--apply' not in sys.argv or not items:
            return
        backup = path.with_name('assets-before-camera-naming-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '.sqlite3')
        with sqlite3.connect(path) as source, sqlite3.connect(backup) as target:
            source.backup(target)
        now = datetime.now(timezone.utc).isoformat(timespec='seconds')
        for row in items:
            db.execute("UPDATE assets SET name_manual=0,naming_status='pending',status='queued',updated_at=? WHERE id=? AND naming_status='filename' AND title=?", (now, row['id'], row['title']))
        print('Queued', len(items), 'for naming; original files unchanged.')


if __name__ == '__main__':
    main()
