import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ModuleKind, transpileModule } from 'typescript';
import { previewDocument } from '../lib/preview-document.ts';

test('preview CSP authorizes the exact static CSS and no additional styles', async () => {
  const document = await previewDocument('<p>A preview</p>');
  const css = document.match(/<style>([\s\S]*?)<\/style>/)?.[1];
  const policy = document.match(
    /http-equiv="Content-Security-Policy" content="([^"]+)"/,
  )?.[1];
  assert.ok(css);
  assert.ok(policy);
  const expectedHash = createHash('sha256')
    .update(css, 'utf8')
    .digest('base64');
  const directives = new Map(
    policy
      .split(';')
      .filter((value) => value.trim())
      .map((value) => {
        const [name, ...sources] = value.trim().split(/\s+/);
        return [name, sources];
      }),
  );
  assert.deepEqual(directives.get('style-src'), [`'sha256-${expectedHash}'`]);
  for (const directive of [
    'default-src',
    'script-src',
    'base-uri',
    'form-action',
  ]) {
    assert.deepEqual(directives.get(directive), ["'none'"]);
  }
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval|https?:|data:|\*/);
  assert.match(document, /<meta name="referrer" content="no-referrer">/);
});

test('rendering works without secure-context browser cryptography', async () => {
  const source = readFileSync(
    new URL('../lib/preview-document.ts', import.meta.url),
    'utf8',
  );
  const compiled = transpileModule(source, {
    compilerOptions: { module: ModuleKind.CommonJS },
  });
  const isolatedExports = {};
  // Isolate this module instead of altering process-wide browser globals.
  runInNewContext(compiled.outputText, {
    exports: isolatedExports,
    crypto: {},
  });
  const body =
    '<h1>LAN preview</h1><p>Works on an HTTP local-network origin.</p>';
  const document = await isolatedExports.previewDocument(body);
  assert.match(document, /<body><h1>LAN preview<\/h1>/);
  assert.equal(document, await previewDocument(body));
});
