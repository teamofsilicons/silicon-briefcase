import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { requestId } from '../lib/request-id.ts';

test('prefers native UUID generation and preserves its receiver', () => {
  const expected = '40cfe966-908e-4b6f-9b16-8fa234f04af7';
  const source = {
    randomUUID() {
      assert.equal(this, source);
      return expected;
    },
    getRandomValues() {
      assert.fail('Native UUID generation should be preferred.');
    },
  };
  assert.equal(requestId(source), expected);
});

test('LAN fallback sets version and variant without losing other random bits', () => {
  let count = 0;
  const source = {
    getRandomValues(bytes) {
      assert.equal(this, source);
      assert.ok(bytes instanceof Uint8Array);
      assert.equal(bytes.length, 16);
      bytes.forEach((_, index) => {
        bytes[index] = index;
      });
      count++;
      return bytes;
    },
  };
  assert.equal(requestId(source), '00010203-0405-4607-8809-0a0b0c0d0e0f');
  assert.equal(count, 1);
  assert.equal(
    requestId({ getRandomValues: (bytes) => bytes.fill(255) }),
    'ffffffff-ffff-4fff-bfff-ffffffffffff',
  );
});

test('fallback uses fresh cryptographic randomness for each operation', () => {
  const source = { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) };
  const ids = Array.from({ length: 128 }, () => requestId(source));
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids)
    assert.match(
      id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
});

test('fails explicitly instead of falling back to insecure randomness', () => {
  assert.throws(() => requestId({}), /Secure randomness is unavailable/);
});
