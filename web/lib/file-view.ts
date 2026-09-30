import type { Entry } from './api';

export type FileSort = { key: string; direction: 'asc' | 'desc' };
type SortKey = 'name' | 'root_type' | 'updated_at' | 'size';

const sortableKeys = new Set<string>([
  'name',
  'root_type',
  'updated_at',
  'size',
]);
const collator = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
});

/** One order for both file views, over precisely the entries already loaded. */
export function sortEntries(items: Entry[], sort?: FileSort | null): Entry[] {
  // Keep the API's order unless the user chooses a supported column.
  if (!sort || !sortableKeys.has(sort.key)) return items;
  const key = sort.key as SortKey;
  return items
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const left = a.entry[key];
      const right = b.entry[key];
      const leftEmpty = left == null || left === '';
      const rightEmpty = right == null || right === '';
      // Folders have no byte size. They remain last in either direction.
      if (leftEmpty || rightEmpty)
        return leftEmpty === rightEmpty
          ? a.index - b.index
          : leftEmpty
            ? 1
            : -1;
      const comparison =
        typeof left === 'number' && typeof right === 'number'
          ? left - right
          : collator.compare(String(left), String(right));
      return (
        (sort.direction === 'desc' ? -comparison : comparison) ||
        a.index - b.index
      );
    })
    .map(({ entry }) => entry);
}
