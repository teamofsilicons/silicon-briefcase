'use client';

/**
 * Briefcase's frame for signed-in pages, the account site's shell (silicon-accounts
 * components/foundation/shell/account-shell.tsx) with Briefcase's contents: a top bar with the brand (home), search
 * centred and the account menu; then the section list beside the page from 900px, in a bottom sheet opened from the
 * top bar below that. The page is a white box with an 8px corner and a hairline on the shell's grey; from 900px the
 * frame holds still and only the page box scrolls.
 */
import {
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Menu } from 'lucide-react';
import { BottomSheet } from '@teamofsilicons/silicon-ui/bottom-sheet';
import { Button } from '@teamofsilicons/silicon-ui/button';
import { Wordmark } from './brand';
import styles from './shell.module.css';

/** Under 900px the section list moves from beside the page into a bottom sheet. */
const NARROW = '(max-width: 899px)';
const subscribeNarrow = (change: () => void) => {
  const media = window.matchMedia(NARROW);
  media.addEventListener('change', change);
  return () => media.removeEventListener('change', change);
};
const readNarrow = () => window.matchMedia(NARROW).matches;

export function useNarrow() {
  return useSyncExternalStore(subscribeNarrow, readNarrow, () => false);
}

/** Phones (under 640px): lists read best, so grids become lists there. */
const PHONE = '(max-width: 639px)';
const subscribePhone = (change: () => void) => {
  const media = window.matchMedia(PHONE);
  media.addEventListener('change', change);
  return () => media.removeEventListener('change', change);
};
const readPhone = () => window.matchMedia(PHONE).matches;
export function usePhone() {
  return useSyncExternalStore(subscribePhone, readPhone, () => false);
}

export interface AppShellProps {
  /** Where the brand goes, and what a plain click on it does instead (in-app navigation). */
  brandHref: string;
  onBrand?: () => void;
  /** The search control in the middle of the top bar. */
  search?: ReactNode;
  /** The end of the top bar: the account menu. */
  account?: ReactNode;
  /** The section list; `close` closes the phone's sheet after a choice. */
  sidebar?: (close: () => void) => ReactNode;
  /** Names the phone's sheet of sections. */
  sheetTitle?: string;
  /** Props for the page box (<main>), such as drop handlers. */
  mainProps?: HTMLAttributes<HTMLElement> & Record<`data-${string}`, unknown>;
  children: ReactNode;
}

export function AppShell({
  brandHref,
  onBrand,
  search,
  account,
  sidebar,
  sheetTitle = 'Briefcase',
  mainProps,
  children,
}: AppShellProps) {
  const narrow = useNarrow();
  const [sheetOpen, setSheetOpen] = useState(false);
  const close = () => setSheetOpen(false);
  return (
    <div className={styles.shell}>
      <a href="#main" data-sq="surface" className="skip-link">
        Skip to content
      </a>
      <header className={styles.top}>
        <a
          href={brandHref}
          aria-label="Team of Silicons Briefcase, all files"
          data-sq="surface"
          className={styles.brand}
          onClick={(event: MouseEvent<HTMLAnchorElement>) => {
            if (
              !onBrand ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey
            )
              return;
            event.preventDefault();
            onBrand();
          }}
        >
          <Wordmark />
        </a>
        {search ?? <span />}
        <span className={styles.topEnd}>
          {account}
          {narrow && sidebar ? (
            <BottomSheet
              title={sheetTitle}
              open={sheetOpen}
              onOpenChange={setSheetOpen}
              trigger={
                <Button variant="ghost" size="sm" aria-label="Sections">
                  <Menu size={18} strokeWidth={2} aria-hidden="true" />
                </Button>
              }
            >
              {sidebar(close)}
            </BottomSheet>
          ) : null}
        </span>
      </header>
      <div className={styles.body} data-sidebar={sidebar ? '' : undefined}>
        {sidebar && !narrow ? (
          <aside className={styles.aside}>{sidebar(close)}</aside>
        ) : null}
        <main
          id="main"
          data-sq-native=""
          tabIndex={-1}
          {...mainProps}
          className={
            styles.main +
            (mainProps?.className ? ' ' + mainProps.className : '')
          }
        >
          {children}
        </main>
      </div>
    </div>
  );
}

/** A page outside the shell (sign-in, a choice of workspace, opening): the grey canvas with one centred card. */
export function CardScreen({
  children,
  footer,
}: {
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className={styles.cardScreen}>
      <main id="main" className={styles.cardMain}>
        <div data-sq="surface" className={styles.card}>
          {children}
        </div>
      </main>
      {footer ? <footer className={styles.cardFooter}>{footer}</footer> : null}
    </div>
  );
}
