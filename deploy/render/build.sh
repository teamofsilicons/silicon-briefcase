#!/usr/bin/env bash
# Build the Lambda zip for Python 3.14 on arm64: ./build.sh OUTPUT.zip
# The same inputs give the same bytes, so the hash can name the object.
set -euo pipefail

out="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

python3 -m pip install --quiet --disable-pip-version-check --no-cache-dir --no-compile --no-deps \
  --only-binary=:all: --require-hashes --implementation cp --python-version 3.14 \
  --platform manylinux_2_28_aarch64 --platform manylinux2014_aarch64 \
  --target "$work" -r "$here/requirements.txt"
cp "$here/handler.py" "$work/"

cd "$work"
rm -rf bin
find . -depth \( -name __pycache__ -o -name tests -o -name '*.pyi' -o -name '*.pxd' -o -name '*.pyx' \) -exec rm -rf {} +
find . -type d -exec chmod 755 {} +
find . -type f -exec chmod 644 {} +
find . -exec touch -h -t 202001010000 {} +
unpacked=$(($(find . -type f -exec cat {} + | wc -c)))
if ((unpacked >= 250000000)); then
  echo "too large for Lambda: $unpacked bytes unpacked" >&2
  exit 1
fi
rm -f "$out"
find . -type f | LC_ALL=C sort | zip -q -X -9 "$out" -@
echo "$out: $(($(wc -c <"$out"))) bytes, $unpacked unpacked"
shasum -a 256 "$out"
