import test from 'node:test';
import assert from 'node:assert/strict';
import { sortEntries } from '../lib/file-view.ts';

function file(id, overrides = {}) {
  return {
    id,
    name: id,
    path: `public/${id}`,
    type: 'file',
    root_type: 'public',
    size: 0,
    updated_at: '2026-09-30T10:00:00Z',
    content_type: 'text/plain',
    render: null,
    effective_access: ['read'],
    visibility: 'public',
    owner: null,
    permanent_url: `/org/demo/public/${id}`,
    deleted_at: null,
    ...overrides,
  };
}
const ids = (entries) => entries.map(({ id }) => id);

test('byte sizes sort numerically, including zero', () => {
  const entries = [
    file('large', { size: 10000 }),
    file('empty', { size: 0 }),
    file('small', { size: 90 }),
  ];
  assert.deepEqual(
    ids(sortEntries(entries, { key: 'size', direction: 'asc' })),
    ['empty', 'small', 'large'],
  );
  assert.deepEqual(
    ids(sortEntries(entries, { key: 'size', direction: 'desc' })),
    ['large', 'small', 'empty'],
  );
});

test('filenames use natural numbering and ignore case while preserving ties', () => {
  const entries = [
    file('ten', { name: 'Design 10.md' }),
    file('upper', { name: 'DESIGN 2.md' }),
    file('lower', { name: 'design 2.md' }),
    file('one', { name: 'design 1.md' }),
  ];
  assert.deepEqual(
    ids(sortEntries(entries, { key: 'name', direction: 'asc' })),
    ['one', 'upper', 'lower', 'ten'],
  );
  assert.deepEqual(
    ids(sortEntries(entries, { key: 'name', direction: 'desc' })),
    ['ten', 'upper', 'lower', 'one'],
  );
});

test('missing sizes and modified dates stay last in both directions', () => {
  const entries = [
    file('folder-a', { type: 'folder', size: null, updated_at: null }),
    file('older', { size: 20, updated_at: '2026-09-01T10:00:00Z' }),
    file('folder-b', { type: 'folder', size: null, updated_at: null }),
    file('newer', { size: 200, updated_at: '2026-09-30T10:00:00Z' }),
  ];
  for (const key of ['size', 'updated_at']) {
    assert.deepEqual(ids(sortEntries(entries, { key, direction: 'asc' })), [
      'older',
      'newer',
      'folder-a',
      'folder-b',
    ]);
    assert.deepEqual(ids(sortEntries(entries, { key, direction: 'desc' })), [
      'newer',
      'older',
      'folder-a',
      'folder-b',
    ]);
  }
});

test('access boundary sorts predictably', () => {
  const entries = [
    file('team', { root_type: 'tag' }),
    file('everyone', { root_type: 'public' }),
    file('own', { root_type: 'private' }),
  ];
  assert.deepEqual(
    ids(sortEntries(entries, { key: 'root_type', direction: 'asc' })),
    ['own', 'everyone', 'team'],
  );
});

test('shared view order preserves the loaded set and survives table sorting again', () => {
  const entries = [
    file('third', { size: 300 }),
    file('first', { size: 10 }),
    file('second', { size: 80 }),
  ];
  const visible = sortEntries(entries, { key: 'size', direction: 'asc' });
  // Arc's table can reapply the chosen sort; the grid renders this order as-is.
  const tableRows = sortEntries(visible, { key: 'size', direction: 'asc' });
  const gridCards = visible;
  assert.deepEqual(ids(tableRows), ['first', 'second', 'third']);
  assert.deepEqual(ids(gridCards), ids(tableRows));
  assert.deepEqual(new Set(visible), new Set(entries));
  assert.equal(visible.length, entries.length);
});

test('sorting never mutates the API array or entries', () => {
  const entries = Object.freeze([
    Object.freeze(file('zeta')),
    Object.freeze(file('alpha')),
  ]);
  const snapshot = JSON.stringify(entries);
  assert.deepEqual(
    ids(sortEntries(entries, { key: 'name', direction: 'asc' })),
    ['alpha', 'zeta'],
  );
  assert.equal(JSON.stringify(entries), snapshot);
});

test('no sort or an unsupported column preserves API order', () => {
  const entries = [file('zeta'), file('alpha'), file('middle')];
  for (const sort of [undefined, null, { key: 'actions', direction: 'asc' }]) {
    assert.deepEqual(ids(sortEntries(entries, sort)), [
      'zeta',
      'alpha',
      'middle',
    ]);
  }
  assert.deepEqual(sortEntries([], { key: 'size', direction: 'desc' }), []);
});
