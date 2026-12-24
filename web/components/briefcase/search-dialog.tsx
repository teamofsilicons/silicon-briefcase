'use client';

/**
 * The ⌘K search, opened from the top bar as on the account site: Silicon UI's headerless Dialog near the top, a search
 * field, then the places you can go. Enter searches every file name and the words inside documents.
 */
import { useState, type ReactNode } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { Dialog, DialogContent } from '@teamofsilicons/silicon-ui/dialog';
import { SearchField } from '@teamofsilicons/silicon-ui/search-field';
import { RowButton, Section, Tile } from '@/components/shell/page';
import styles from './dialogs.module.css';

export type Place = { key: string; label: string; icon: ReactNode };

export default function SearchDialog({
  open,
  onOpenChange,
  initial,
  places,
  onSearch,
  onGo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: string;
  places: Place[];
  onSearch: (query: string) => void;
  onGo: (key: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Search files"
        hideHeader
        placement="top"
        className={styles.search}
      >
        {open ? (
          <SearchBody
            initial={initial}
            places={places}
            onSearch={(query) => {
              onOpenChange(false);
              onSearch(query);
            }}
            onGo={(key) => {
              onOpenChange(false);
              // Move after the dialog starts closing, so focus returns before the page changes.
              requestAnimationFrame(() => onGo(key));
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function SearchBody({
  initial,
  places,
  onSearch,
  onGo,
}: {
  initial: string;
  places: Place[];
  onSearch: (query: string) => void;
  onGo: (key: string) => void;
}) {
  const [query, setQuery] = useState(initial);
  const words = query.trim().toLowerCase();
  const matching = places.filter((place) =>
    place.label.toLowerCase().includes(words),
  );
  return (
    <form
      data-sq="surface"
      className={styles.palette}
      onSubmit={(event) => {
        event.preventDefault();
        if (query.trim()) onSearch(query.trim());
      }}
    >
      <div className={styles.paletteField}>
        <SearchField
          label="Search files"
          placeholder="Search file names and words inside documents"
          value={query}
          onValueChange={setQuery}
        />
      </div>
      <div className={styles.searchList}>
        {query.trim() ? (
          <Section id="search-files" label="Search">
            <RowButton
              onClick={() => onSearch(query.trim())}
              lead={
                <Tile>
                  <Search />
                </Tile>
              }
              title={<>Search files for “{query.trim()}”</>}
              detail="Names and the words inside documents"
              end={
                <CornerDownLeft
                  size={16}
                  strokeWidth={2}
                  aria-hidden="true"
                  className={styles.searchHint}
                />
              }
              chevron={false}
            />
          </Section>
        ) : null}
        {matching.length ? (
          <>
            <p className={styles.searchGroup}>Go to</p>
            <Section id="search-places" label="Go to">
              {matching.map((place) => (
                <RowButton
                  key={place.key}
                  onClick={() => onGo(place.key)}
                  lead={<Tile>{place.icon}</Tile>}
                  title={place.label}
                />
              ))}
            </Section>
          </>
        ) : null}
      </div>
    </form>
  );
}
