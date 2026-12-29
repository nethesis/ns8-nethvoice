# Copyright (C) 2026 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-3.0-or-later
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / 'imageroot/actions/configure-module/95service_adjust'


class ServiceAdjustTest(unittest.TestCase):
    def run_adjust(self, step):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            stub = root / 'stub'
            stub.write_text(f'#!{sys.executable}\n' + '''import json,os,sys
from pathlib import Path
name=Path(sys.argv[0]).name
args=sys.argv[1:]
with open(os.environ['TEST_CALLS'],'a') as output:
    output.write(json.dumps([name,*args])+'\\n')
if name=='podman':
    step=os.environ['TEST_STEP']
    if step=='fail':
        sys.exit(1)
    print(step)
''')
            stub.chmod(0o755)
            for name in ['systemctl', 'podman']:
                (root / name).symlink_to(stub)
            (root / 'passwords.env').write_text('MARIADB_ROOT_PASSWORD=secret\n')
            calls = root / 'calls'
            calls.touch()
            script = SCRIPT.read_text().replace('/usr/bin/podman', 'podman').replace('/usr/bin/systemctl', 'systemctl')
            result = subprocess.run(['bash', '-c', script], cwd=root, capture_output=True, text=True,
                                    env=dict(os.environ, PATH=str(root) + ':' + os.environ['PATH'],
                                             TEST_CALLS=str(calls), TEST_STEP=step,
                                             NETHVOICE_MARIADB_PORT='20004'))
            return result, [json.loads(line) for line in calls.read_text().splitlines()]

    def restarted(self, calls):
        return [call[3:] for call in calls if call[:3] == ['systemctl', '--user', 'restart']]

    def test_completed_setup_restarts_server_and_middleware(self):
        result, calls = self.run_adjust('13')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.restarted(calls), [['nethcti-server.service', 'nethcti-middleware.service']])

    def test_setup_in_progress_starts_only_the_middleware(self):
        for step in ('0', '1', '9'):
            with self.subTest(step=step):
                result, calls = self.run_adjust(step)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.restarted(calls), [['nethcti-middleware.service']])

    def test_unreadable_step_starts_only_the_middleware(self):
        result, calls = self.run_adjust('fail')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.restarted(calls), [['nethcti-middleware.service']])

    def test_no_step_ever_leaves_the_middleware_stopped(self):
        for step in ('', '0', '9', '10', '13', 'fail'):
            with self.subTest(step=step):
                _, calls = self.run_adjust(step)
                self.assertTrue(any('nethcti-middleware.service' in units for units in self.restarted(calls)))


if __name__ == '__main__':
    unittest.main()
