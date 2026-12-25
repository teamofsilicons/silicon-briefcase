#!/usr/bin/env python3
"""Run install-accounts-runtime.sh against a stand-in server in a temp folder."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('install-accounts-runtime.sh')
IMAGE = '234951665042.dkr.ecr.us-east-1.amazonaws.com/silicon-briefcase-production@sha256:' + 'a' * 64
SECRET = {
    'BRIEFCASE_DATABASE_URL': 'postgres://api@db/briefcase_accounts',
    'BRIEFCASE_WORKER_DATABASE_URL': 'postgres://worker@db/briefcase_accounts',
    'BRIEFCASE_APP_SECRET': 'app',
    'BRIEFCASE_ACCOUNTS_WEBHOOK_SECRET': 'hook',
    'BRIEFCASE_S3_KEY_PREFIX': 'accounts',
    'BRIEFCASE_BIND_ADDR': '0.0.0.0:8180',
}
STUBS = {
    'aws': 'case "$*" in *get-secret-value*) printf %s "$TEST_SECRET";; esac',
    'docker': 'cat >/dev/null </dev/null',
    'install': 'for path; do :; done; mkdir -p "$path"',  # The real one needs root for -o.
    'systemctl': 'echo "$*" >> "$TEST_LOG"',
    'curl': 'exit "$TEST_CURL"',
    'sleep': ':',
}


class AccountsRuntimeTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='briefcase-runtime-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.config = self.root / 'etc/silicon-briefcase/accounts'
        self.units = self.root / 'etc/systemd/system'
        for path in (self.config, self.units, self.root / 'bin'):
            path.mkdir(parents=True)
        for name, body in STUBS.items():
            stub = self.root / 'bin' / name
            stub.write_text(f'#!/bin/sh\n{body}\n')
            stub.chmod(0o755)
        script = SCRIPT.read_text()
        for path in ('/etc/silicon-briefcase', '/etc/systemd', '/var/lib/silicon-briefcase'):
            script = script.replace(path, f'{self.root}{path}')
        self.script = self.root / 'install.sh'
        self.script.write_text(script)
        for name in ('api', 'worker'):
            (self.config / f'{name}.env').write_text(
                'BRIEFCASE_GEMINI_API_KEY=only-here=1\nBRIEFCASE_TELEMETRY_URL=old\nBRIEFCASE_APP_SECRET=old\nBRIEFCASE_DATABASE_MAX_CONNECTIONS=9\n')
            (self.units / f'silicon-briefcase-accounts-{name}.service').write_text('previous unit')

    def release(self, secret=SECRET, ready=True):
        env = {**os.environ, 'PATH': f"{self.root / 'bin'}{os.pathsep}{os.environ['PATH']}",
               'TEST_SECRET': json.dumps(secret), 'TEST_LOG': str(self.root / 'log'),
               'TEST_CURL': '0' if ready else '22'}
        return subprocess.run(['bash', str(self.script), IMAGE], env=env, text=True, capture_output=True)

    def settings(self, name):
        return dict(line.split('=', 1) for line in (self.config / f'{name}.env').read_text().splitlines())

    def files(self):
        return {path.name: path.read_text() for folder in (self.config, self.units) for path in folder.iterdir()}

    def test_settings_only_the_server_has_survive_a_release(self):
        result = self.release()
        self.assertEqual(result.returncode, 0, result.stderr)
        api, worker = self.settings('api'), self.settings('worker')
        self.assertEqual(api['BRIEFCASE_GEMINI_API_KEY'], 'only-here=1')
        self.assertEqual(worker['BRIEFCASE_GEMINI_API_KEY'], 'only-here=1')
        self.assertEqual(api['BRIEFCASE_APP_SECRET'], 'app')
        self.assertNotIn('BRIEFCASE_APP_SECRET', worker)
        self.assertEqual(worker['BRIEFCASE_DATABASE_MAX_CONNECTIONS'], '2')
        self.assertNotIn('BRIEFCASE_TELEMETRY_URL', {**api, **worker})
        self.assertIn('BRIEFCASE_GEMINI_API_KEY', result.stdout)
        self.assertNotIn('only-here', result.stdout + result.stderr)
        self.assertIn(IMAGE, self.files()['silicon-briefcase-accounts-api.service'])

    def test_the_secret_wins_and_reaches_the_worker(self):
        self.assertEqual(self.release({**SECRET, 'BRIEFCASE_GEMINI_API_KEY': 'new'}).returncode, 0)
        for name in ('api', 'worker'):
            self.assertEqual(self.settings(name)['BRIEFCASE_GEMINI_API_KEY'], 'new')

    def assert_put_back(self, **options):
        before = self.files()
        self.assertEqual(self.release(**options).returncode, 1)
        self.assertEqual(self.files(), before)
        self.assertTrue((self.root / 'log').read_text().splitlines()[-1].startswith('restart '))

    def test_a_release_that_never_gets_ready_is_undone(self):
        self.assert_put_back(ready=False)

    def test_an_incomplete_secret_is_undone(self):
        self.assert_put_back(secret={})


if __name__ == '__main__':
    unittest.main()
