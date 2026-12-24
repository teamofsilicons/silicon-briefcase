'use client';

/**
 * Briefcase's section list, drawn as the account site's sidebar (silicon-accounts
 * components/foundation/shell/sidebar.tsx): Silicon UI's NavList with every section, a count where something waits,
 * and the other sites at the foot as small grey chips. Above it, the workspace you are in, which opens the choice of
 * workspace. The shell shows it beside the page from 900px and inside a bottom sheet on narrower screens.
 */
import type { ReactNode } from 'react';
import {
  Bell,
  ChevronsUpDown,
  Clock,
  Files,
  Globe,
  Lock,
  Settings,
  Trash2,
  Users,
} from 'lucide-react';
import { Badge } from '@teamofsilicons/silicon-ui/badge';
import { ButtonLink } from '@teamofsilicons/silicon-ui/button-link';
import {
  NavItem,
  NavList,
  NavSection,
} from '@teamofsilicons/silicon-ui/nav-list';
import styles from './sidebar.module.css';

export type SectionKey =
  | 'files'
  | 'recent'
  | 'public'
  | 'private'
  | 'notifications'
  | 'bin'
  | 'settings'
  | `space:${string}`;

export type SidebarSection = {
  key: SectionKey;
  label: string;
  href: string;
  icon: ReactNode;
};

const icon = (Icon: typeof Files) => (
  <Icon strokeWidth={2} aria-hidden="true" />
);

export const SECTION_ICONS = {
  files: icon(Files),
  recent: icon(Clock),
  public: icon(Globe),
  private: icon(Lock),
  space: icon(Users),
  notifications: icon(Bell),
  bin: icon(Trash2),
  settings: icon(Settings),
};

export const ELSEWHERE = [
  {
    key: 'docs',
    label: 'Docs',
    href: 'https://docs.briefcase.teamofsilicons.com/',
  },
  {
    key: 'iam',
    label: 'Organisations',
    href: 'https://iam.teamofsilicons.com/',
  },
  {
    key: 'accounts',
    label: 'Accounts',
    href: 'https://accounts.teamofsilicons.com/',
  },
];

export function Sidebar({
  org,
  active,
  files,
  spaces,
  more,
  unread,
  switchLocked,
  onSwitch,
  onGo,
  onNavigate,
}: {
  org: string;
  active: SectionKey | undefined;
  /** All files, Recent, Public, Private. */
  files: SidebarSection[];
  /** Team spaces (tag folders at the top level). */
  spaces: SidebarSection[];
  /** Notifications, Bin, Settings. */
  more: SidebarSection[];
  unread: number;
  /** Why the workspace can't change now (an upload in progress). */
  switchLocked?: string;
  onSwitch: () => void;
  onGo: (key: SectionKey) => void;
  /** Called when a row is chosen (closes the phone sheet). */
  onNavigate?: () => void;
}) {
  const item = (section: SidebarSection) => (
    <NavItem
      key={section.key}
      href={section.href}
      icon={section.icon}
      active={section.key === active}
      trailing={
        section.key === 'notifications' && unread > 0 ? (
          <Badge tone="warning" size="sm" aria-label={`${unread} unread`}>
            {unread}
          </Badge>
        ) : undefined
      }
    >
      {section.label}
    </NavItem>
  );
  return (
    <div className={styles.sidebar}>
      <div className={styles.head}>
        <NavList label="Current workspace" onNavigate={onNavigate}>
          <NavItem
            icon={
              <span data-sq="surface" className={styles.orgMark}>
                {org.slice(0, 1).toUpperCase()}
              </span>
            }
            trailing={
              <ChevronsUpDown
                className={styles.switchIcon}
                size={16}
                strokeWidth={2}
                aria-hidden="true"
              />
            }
            disabled={!!switchLocked}
            reason={switchLocked}
            onSelect={onSwitch}
          >
            {org}
          </NavItem>
        </NavList>
      </div>
      <div
        className={styles.lists}
        onClickCapture={(event) => {
          // NavList rows are links (so they open in a new tab); a plain click moves inside the workspace.
          const anchor = (event.target as HTMLElement).closest('a');
          if (
            !anchor ||
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          const section = [...files, ...spaces, ...more].find(
            (entry) => entry.href === anchor.getAttribute('href'),
          );
          if (!section) return;
          event.preventDefault();
          onGo(section.key);
        }}
      >
        <NavList label="Briefcase sections" onNavigate={onNavigate}>
          {files.map(item)}
          {more.map(item)}
          {spaces.length ? (
            <NavSection label="Team spaces">{spaces.map(item)}</NavSection>
          ) : null}
        </NavList>
      </div>
      <nav className={styles.foot} aria-label="Other sites">
        {ELSEWHERE.map((site) => (
          <ButtonLink
            key={site.key}
            href={site.href}
            variant="soft"
            size="xs"
            target="_blank"
            rel="noopener noreferrer"
          >
            {site.label}
          </ButtonLink>
        ))}
      </nav>
    </div>
  );
}
