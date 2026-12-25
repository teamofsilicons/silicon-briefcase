#!/usr/bin/env python3
"""Run install-native.sh against a stand-in server in a temp folder."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('install-native.sh')
OWNER = {'username': 'own/er', 'password': 'pa$s:"w@rd'}
API = '''# as docker reads it
BRIEFCASE_BIND_ADDR=0.0.0.0:8180
BRIEFCASE_DATABASE_URL=postgres://api:secret-api@db:5432/briefcase_accounts?sslmode=verify-full&sslrootcert=/ca.pem
BRIEFCASE_S3_KEY_PREFIX=accounts
BRIEFCASE_GEMINI_API_KEY='a "b" \\c $d `e` #f=g\x20
'''
WORKER = '''BRIEFCASE_WORKER_DATABASE_URL=postgres://worker:secret-worker@db/briefcase_accounts
BRIEFCASE_S3_KEY_PREFIX=accounts
'''
# A program that says "broken" makes its service unhealthy for as long as `current` points at its release.
STUBS = {
    'id': 'echo 0',
    'uname': 'echo aarch64',
    'ldd': ':',
    'getent': 'exit 2',
    'groupadd': ':',
    'useradd': 'echo "useradd $*" >> "$ROOT/log"',
    'install': 'for path; do :; done; mkdir -p "$path"',
    'chown': 'echo "chown $*" >> "$ROOT/log"',
    'swapon': '[ "$1" != --show ] || { cat "$ROOT/swap" 2>/dev/null || :; exit 0; }; echo on > "$ROOT/swap"; echo "swapon $*" >> "$ROOT/log"',
    'dd': 'for arg; do case $arg in of=*) : > "${arg#of=}";; esac; done',
    'mkswap': ':',
    'sysctl': ':',
    'journalctl': ':',
    'sleep': ':',
    'aws': 'printf %s "$OWNER"',
    'systemd-run': 'echo "systemd-run $*" >> "$ROOT/log"; for arg; do case $arg in *EnvironmentFile=*) cat "${arg#*EnvironmentFile=}" > "$ROOT/migrated";; esac; done; exit "$MIGRATION"',
    'systemctl': '''echo "$*" >> "$ROOT/log"
[ "$1" != show ] || if grep -qs broken "$ROOT/opt/silicon-briefcase/current-backend/bin/briefcase-worker"; then echo 2; else echo 0; fi''',
    'curl': '''case "$*" in *8180*) app=current-backend/bin/briefcase-api;; *) app=current-web/web/server.js;; esac
if grep -qs broken "$ROOT/opt/silicon-briefcase/$app"; then printf 503; else printf 200; fi''',
}
if sys.platform == 'darwin':  # Its sha256sum has no --quiet.
    STUBS['sha256sum'] = 'exec shasum -a 256 "$@"'
BACKEND, WEB = 'briefcase-api briefcase-worker', 'briefcase-web'


class NativeTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix='briefcase-native-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.base = self.root / 'opt/silicon-briefcase'
        self.settings = self.root / 'etc/silicon-briefcase'
        self.units = self.root / 'etc/systemd/system'
        for path in (self.base, self.settings / 'accounts', self.units, self.root / 'etc/sysctl.d', self.root / 'run',
                     self.root / 'var/lib', self.root / 'bin'):
            path.mkdir(parents=True)
        (self.root / 'etc/fstab').touch()
        for name, body in STUBS.items():
            stub = self.root / 'bin' / name
            stub.write_text(f'#!/bin/sh\n{body}\n')
            stub.chmod(0o755)
        script = SCRIPT.read_text()
        for path in ('/opt/silicon-briefcase', '/etc/', '/var/lib/', '/run/', '/briefcase.swap'):
            script = script.replace(path, f'{self.root}{path}')
        (self.root / 'install.sh').write_text(script)
        (self.base / 'aws-rds-global-bundle.pem').touch()
        self.original(api=API, worker=WORKER, web='SESSION_SECRET=$x\n')
        for name in ('api', 'worker', 'web'):
            (self.units / f'silicon-briefcase-accounts-{name}.service').write_text('container')

    def original(self, **settings):
        for name, text in settings.items():
            path = 'accounts-web.env' if name == 'web' else f'accounts/{name}.env'
            (self.settings / path).write_text(text)

    def converted(self, name):
        path = self.settings / ('accounts-web.systemd.env' if name == 'web' else f'accounts/{name}.systemd.env')
        return path.read_text() if path.exists() else None

    def build(self, letter, **broken):
        programs = {'bin/briefcase-api': 'api', 'bin/briefcase-worker': 'worker', 'bin/briefcase-migrate': 'migrate',
                    'node/node': 'node', 'web/server.js': 'web'}
        files = {path: f'{letter} {"broken" if broken.get(name) else "good"}' for path, name in programs.items()}
        files['SOURCE_REVISION'] = letter * 40 + '\n'
        files['SHA256SUMS'] = ''.join(f'{hashlib.sha256(text.encode()).hexdigest()}  ./{path}\n'
                                      for path, text in files.items())
        tarball = self.root / f'{letter}.tar.gz'
        with tarfile.open(tarball, 'w:gz') as archive:
            for path, text in files.items():
                entry = tarfile.TarInfo(f'./{path}')
                entry.size, entry.mode = len(text), 0o755
                archive.addfile(entry, io.BytesIO(text.encode()))
        return tarball

    def run_script(self, *args, migration=0):
        (self.root / 'log').write_text('')
        env = {**os.environ, 'PATH': f"{self.root / 'bin'}{os.pathsep}{os.environ['PATH']}", 'ROOT': str(self.root),
               'OWNER': json.dumps(OWNER), 'MIGRATION': str(migration)}
        result = subprocess.run(['bash', str(self.root / 'install.sh'), *map(str, args)], env=env, text=True,
                                capture_output=True)
        self.calls = (self.root / 'log').read_text().splitlines()
        self.assertEqual(list((self.root / 'run').iterdir()), [])
        for secret in ('secret-api', 'secret-worker', 'pa$s', 'pa%24s', '$d'):
            self.assertNotIn(secret, result.stdout + result.stderr + '\n'.join(self.calls))
        return result

    def release(self, letter, *part, migration=0, **broken):
        tarball = self.build(letter, **broken)
        digest = hashlib.sha256(tarball.read_bytes()).hexdigest()
        return self.run_script(tarball, digest, letter * 40, *part, migration=migration)

    def released(self, letter, *part):
        result = self.release(letter, *part)
        self.assertEqual(result.returncode, 0, result.stderr)

    def runs(self, part):
        link = self.base / f'current-{part}'
        return os.readlink(link)[-1] if link.is_symlink() else 'containers'

    def test_the_first_release_replaces_the_containers(self):
        self.released('a')
        self.assertEqual((self.runs('backend'), self.runs('web')), ('a', 'a'))
        order = [next(i for i, call in enumerate(self.calls) if call.startswith(start)) for start in (
            'swapon', 'systemd-run', f'restart {BACKEND}', f'restart {WEB}', f'enable {BACKEND}',
            'disable silicon-briefcase-accounts-api', f'enable {WEB}', 'disable silicon-briefcase-accounts-web')]
        self.assertEqual(order, sorted(order))
        # Starting a native service is what stops its container.
        unit = (self.units / 'briefcase-api.service').read_text()
        self.assertIn('\nConflicts=silicon-briefcase-accounts-api.service\n', unit)
        self.assertEqual((self.units / 'silicon-briefcase-accounts-api.service').read_text(), 'container')
        self.assertIn('nofail', (self.root / 'etc/fstab').read_text())

    def test_settings_keep_their_value_and_the_originals(self):
        self.original(**{'api.extra': 'BRIEFCASE_FILES_URL=https://files\nBRIEFCASE_BIND_ADDR=0.0.0.0:1\n'})
        self.released('a')
        self.assertEqual(self.converted('api').splitlines(), [
            'BRIEFCASE_BIND_ADDR="127.0.0.1:8180"',
            'BRIEFCASE_DATABASE_URL="postgres://api:secret-api@db:5432/briefcase_accounts'
            '?sslmode=verify-full&sslrootcert=/ca.pem"',
            'BRIEFCASE_FILES_URL="https://files"',
            'BRIEFCASE_GEMINI_API_KEY="\'a \\"b\\" \\\\c \\$d \\`e\\` #f=g "',
            'BRIEFCASE_S3_KEY_PREFIX="accounts"'])
        self.assertNotIn('FILES_URL', self.converted('worker'))
        self.assertEqual(self.converted('web'), 'SESSION_SECRET="\\$x"\n')
        self.assertEqual((self.settings / 'accounts/api.env').read_text(), API)
        self.assertEqual((self.settings / 'accounts/api.systemd.env').stat().st_mode & 0o777, 0o600)

    def test_migrations_use_the_owner_on_the_same_database(self):
        self.released('a')
        self.assertEqual((self.root / 'migrated').read_text(), 'BRIEFCASE_ENVIRONMENT="production"\n'
                         'BRIEFCASE_MIGRATOR_DATABASE_URL="postgres://own%2Fer:pa%24s%3A%22w%40rd@db:5432/'
                         'briefcase_accounts?sslmode=verify-full&sslrootcert=/ca.pem"\n')

    def test_a_failed_first_release_returns_to_the_containers(self):
        for broken in ('api', 'worker', 'web'):
            result = self.release('abc'[('api', 'worker', 'web').index(broken)], **{broken: True})
            self.assertEqual(result.returncode, 1)
            self.assertIn('The backend is back on the containers', result.stderr)
            self.assertEqual((self.runs('backend'), self.runs('web')), ('containers', 'containers'))
            self.assertIn(f'disable --now {BACKEND}', self.calls)
            self.assertIn('enable --now silicon-briefcase-accounts-api silicon-briefcase-accounts-worker', self.calls)
            sessions = [f'chown -R 1000:1000 {self.root}/var/lib/briefcase-browser-sessions',
                        'enable --now silicon-briefcase-accounts-web'] if broken == 'web' else []
            self.assertEqual([call for call in self.calls if 'chown' in call or call.endswith('accounts-web')], sessions)

    def test_a_failed_release_returns_to_the_one_before(self):
        self.released('a')
        settings, unit = self.converted('api'), self.units / 'briefcase-api.service'
        before = unit.read_text()
        (self.base / f'releases/{"a" * 40}/units/briefcase-api.service').write_text(before + '# of a')
        self.original(api=API + 'BRIEFCASE_NEW=1\n')
        self.assertEqual(self.release('b', web=True).returncode, 1)
        self.assertEqual((self.runs('backend'), self.runs('web')), ('a', 'a'))
        self.assertEqual(self.converted('api'), settings)
        self.assertTrue(unit.read_text().endswith('# of a'))
        self.assertEqual([call for call in self.calls if call.startswith('restart')],
                         [f'restart {BACKEND}', f'restart {WEB}'] * 2)
        self.assertFalse((self.base / 'previous-backend').exists())

    def test_a_failed_migration_or_a_refusal_changes_nothing(self):
        def refused(result):
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(self.runs('backend'), 'containers')
            self.assertFalse([call for call in self.calls if call.startswith(('restart', 'enable', 'disable'))])
            self.assertIsNone(self.converted('api'))
        refused(self.release('a', migration=1))
        tarball = self.build('b')
        digest = hashlib.sha256(tarball.read_bytes()).hexdigest()
        refused(self.run_script(tarball, 'a' * 64, 'b' * 40))
        refused(self.run_script(tarball, digest, 'c' * 40))
        refused(self.run_script(tarball, digest, 'b' * 40, 'docs'))
        for change in (('briefcase_accounts', 'briefcase'), ('PREFIX=accounts', 'PREFIX=organizations'),
                       ('BRIEFCASE_S3', 'no value\nBRIEFCASE_S3'), ('a "b"', 'a \x1b')):
            self.original(api=API.replace(*change))
            refused(self.run_script(tarball, digest, 'b' * 40))
            self.assertNotIn('systemd-run', ' '.join(self.calls))

    def test_the_website_alone(self):
        self.released('a')
        self.released('b', 'web')
        self.assertEqual((self.runs('backend'), self.runs('web')), ('a', 'b'))
        self.assertNotIn('systemd-run', ' '.join(self.calls))
        self.assertEqual([call for call in self.calls if call.startswith('restart')], [f'restart {WEB}'])

    def test_rollback_goes_one_release_back_or_to_the_containers(self):
        self.released('a')
        self.released('b')
        self.assertEqual(self.run_script('rollback').returncode, 0)
        self.assertEqual((self.runs('backend'), self.runs('web')), ('a', 'a'))
        self.assertEqual(self.run_script('rollback', 'web').returncode, 0)
        self.assertEqual((self.runs('backend'), self.runs('web')), ('a', 'b'))
        (self.base / 'previous-backend').unlink()
        self.assertEqual(self.run_script('rollback', 'backend').returncode, 0)
        self.assertEqual(self.runs('backend'), 'containers')

    def test_only_its_own_old_releases_are_deleted(self):
        other = self.base / 'releases/kept-by-hand'
        other.mkdir(parents=True)
        self.released('a')
        self.released('a')
        for age, letter in enumerate('bcde'):
            os.utime(self.base / f'releases/{"a" * 40}', (age, age))
            self.released(letter, 'web')
        self.assertEqual({path.name[0] for path in (self.base / 'releases').iterdir()}, {'k', 'a', 'c', 'd', 'e'})


if __name__ == '__main__':
    unittest.main()
