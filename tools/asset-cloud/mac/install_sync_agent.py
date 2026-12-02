"""Install the per-user publisher. Run with the existing app virtualenv Python."""
from pathlib import Path
import os
import plistlib
import shutil
import subprocess
import sys


def main():
    data = Path.home() / 'Library/Application Support/ChillLaboManual'
    runtime = data / 'app'
    config = Path(sys.argv[1]).expanduser() if len(sys.argv) > 1 else data / 'asset-library/cloud-sync-config.json'
    arguments = [str(runtime / '.venv/bin/python'), str(runtime / 'scripts/sync_assets.py'), str(config)]
    if not all(Path(path).is_file() for path in arguments):
        raise SystemExit('The runtime, publisher script, and private config must exist first.')
    label = 'tokyo.chilllabo.asset-cloud-sync'
    logs = Path.home() / 'Library/Logs/ChillLaboKitchenManual'
    logs.mkdir(parents=True, exist_ok=True)
    path = Path.home() / 'Library/LaunchAgents' / (label + '.plist')
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        'Label': label, 'ProgramArguments': arguments, 'WorkingDirectory': str(runtime),
        'RunAtLoad': True, 'StartInterval': 60, 'ThrottleInterval': 30,
        'ProcessType': 'Background', 'EnvironmentVariables': {'PYTHONUNBUFFERED': '1'},
        'StandardOutPath': str(logs / 'asset-cloud-sync.out.log'),
        'StandardErrorPath': str(logs / 'asset-cloud-sync.err.log'),
    }
    if path.exists():
        backup = path.with_suffix('.plist.previous')
        if not backup.exists():
            shutil.copy2(path, backup)
    temporary = path.with_suffix('.plist.new')
    temporary.write_bytes(plistlib.dumps(payload))
    os.chmod(temporary, 0o644)
    os.replace(temporary, path)
    domain = 'gui/' + str(os.getuid())
    subprocess.run(['launchctl', 'bootout', domain + '/' + label], capture_output=True)
    subprocess.run(['launchctl', 'bootstrap', domain, str(path)], check=True)
    print('Installed ' + label + ' (every 60 seconds while logged in)')


if __name__ == '__main__':
    main()
