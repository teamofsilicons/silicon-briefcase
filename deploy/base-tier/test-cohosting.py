#!/usr/bin/env python3
"""Exercise the actual Nginx Accounts-only routes in an isolated loopback process."""
import argparse
import pathlib
import re
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

parser = argparse.ArgumentParser()
parser.add_argument('--nginx', default=shutil.which('nginx') or '/usr/sbin/nginx')
args = parser.parse_args()
source = pathlib.Path(__file__).with_name('accounts-browser.nginx.conf').read_text()
# This process plays CloudFront, so its loopback address is trusted beside the real ranges.
realip = pathlib.Path(__file__).with_name('cloudfront-realip.conf').read_text() + 'set_real_ip_from 127.0.0.1;\n'
def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]
port, legacy, accounts = (free_port() for _ in range(3))
maps = source[:source.index('server {')]
server = source[source.index('server {', source.index('server {') + 1):]
server = re.sub(r'^\s*(listen|server_name|ssl_certificate|ssl_certificate_key) .*;\n', '', server, flags=re.M)
server = server.replace('server {', f'server {{\n listen 127.0.0.1:{port};', 1)
config = realip + (maps + server).replace('4318', str(legacy)).replace('4319', str(accounts))
config += f'\nserver {{ listen 127.0.0.1:{legacy}; return 200 "legacy"; }}\nserver {{ listen 127.0.0.1:{accounts}; add_header X-Seen-For $http_x_forwarded_for always; return 200 "accounts"; }}\n'
cases = [
    ('/', 200, 'accounts'), ('/org/tos/private.txt', 200, 'accounts'),
    ('/org/4eb1de48-df66-4801-ba07-d69f59c81692/apps/extend/image.png', 200, 'accounts'),
    ('/browser/session', 410, None), ('/assets/main.js', 410, None),
    ('/api/v1/uploads', 200, 'accounts'), ('/browser/upload', 410, None),
    ('/auth/callback?code=abc&state=xyz', 200, 'accounts'),
    ('/auth/callback?state=xyz&slt=slt_abc', 400, None),
    ('/auth/callback?error=access_denied&error_description=Cancelled&state=xyz', 200, 'accounts'),
    ('/auth/callback?code=abc&slt=slt_abc&state=xyz', 400, None),
    ('/auth/callback?code=abc&slt=&state=xyz', 400, None),
    ('/auth/callback?code=&slt=slt_abc&state=xyz', 400, None),
    ('/auth/callback?code=abc&error=bad&state=xyz', 400, None),
    ('/auth/callback?code=abc&code=def&state=xyz', 400, None),
    ('/auth/callback?code=abc&state=xyz&state=def', 400, None),
    ('/auth/callback?code=abc&%73lt=slt_abc&state=xyz', 400, None),
    ('/auth/callback?Code=abc&state=xyz', 400, None),
    ('/auth/callback?code=abc', 400, None), ('/auth/callback?state=xyz', 400, None),
]
with tempfile.TemporaryDirectory(prefix='briefcase-nginx-proof-') as directory:
    root = pathlib.Path(directory)
    (root / "logs").mkdir()
    path = root/'nginx.conf'
    path.write_text(f'pid {root}/nginx.pid;\nerror_log {root}/error.log;\nevents {{}}\nhttp {{ access_log off; {config} }}\n')
    subprocess.run([args.nginx, '-p', str(root), '-c', str(path), '-t'], check=True)
    process = subprocess.Popen([args.nginx, '-p', str(root), '-c', str(path), '-g', 'daemon off;'])
    try:
        for _ in range(30):
            try:
                with socket.create_connection(('127.0.0.1', port), timeout=.2): break
            except OSError: time.sleep(.1)
        for route, status, body in cases:
            try: response = urllib.request.urlopen(f'http://127.0.0.1:{port}{route}', timeout=3)
            except urllib.error.HTTPError as error: response = error
            with response:
                actual = response.read().decode()
                assert response.status == status, (route, response.status, status)
                if body is not None: assert actual == body, (route, actual, body)
        # A visitor may send any X-Forwarded-For; CloudFront adds the real address last, and the web app reads the last.
        request = urllib.request.Request(f'http://127.0.0.1:{port}/', headers={'X-Forwarded-For': '198.51.100.1, 203.0.113.7'})
        with urllib.request.urlopen(request, timeout=3) as response:
            seen = response.headers['X-Seen-For']
        assert seen.split(',')[-1].strip() == '203.0.113.7', seen
        print(f'{len(cases)} Nginx Accounts-only routing and callback isolation checks passed, and CloudFront visitors keep their own address')
    finally:
        process.terminate()
        process.wait(timeout=5)
