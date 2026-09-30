'use client';
import {
  BriefcaseBusiness,
  ChevronDown,
  Clock3,
  FolderClosed,
  Globe2,
  LockKeyhole,
  Tags,
  Trash2,
  LogOut,
  ArrowUpRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Accordion } from '@/registry/components/accordion/accordion';
import { UsageMeter } from '@/registry/components/usage-meter/usage-meter';
import { bytes, type BrowserSession, type Entry } from '@/lib/api';
import OrganizationSettings from './organization-settings';
import TestingEnvironments from './testing-environments';

type Props = {
  session: BrowserSession;
  roots: Entry[];
  path: string;
  scope: string;
  storage?: { used_bytes: number; limit_bytes: number };
  onNavigate: (
    path: string,
    scope?: 'files' | 'recent' | 'bin' | 'search',
  ) => void;
  onChooseOrganization: () => void;
  onSignOut: () => void;
  onUnauthorized: () => void;
};

export function WorkspaceNavigation({
  session,
  roots,
  path,
  scope,
  storage,
  onNavigate,
  onChooseOrganization,
  onSignOut,
  onUnauthorized,
}: Props) {
  const links = [
    {
      label: 'All files',
      icon: FolderClosed,
      path: '',
      scope: 'files' as const,
    },
    { label: 'Recent', icon: Clock3, path: '', scope: 'recent' as const },
    {
      label: 'My files',
      icon: LockKeyhole,
      path: 'private/' + session.actor.public_id,
      scope: 'files' as const,
    },
    {
      label: 'Public files',
      icon: Globe2,
      path: 'public',
      scope: 'files' as const,
    },
    { label: 'Bin', icon: Trash2, path: '', scope: 'bin' as const },
  ];
  return (
    <div className="navigation-content">
      {/* Full navigation resets browser-bound workspace state. */}
      {/* eslint-disable-next-line next/no-html-link-for-pages */}
      <a className="briefcase-brand" href="/" aria-label="Briefcase home">
        <BriefcaseBusiness size={26} strokeWidth={1.75} aria-hidden="true" />
        <span>Briefcase</span>
      </a>
      <Button
        variant="outline"
        className="workspace-switcher"
        onClick={onChooseOrganization}
      >
        <span className="workspace-monogram" aria-hidden="true">
          {session.org.charAt(0).toUpperCase()}
        </span>
        <span>
          <strong>{session.org}</strong>
          <small>
            {session.testing ? 'Testing workspace' : 'Organisation workspace'}
          </small>
        </span>
        <ChevronDown size={16} aria-hidden="true" />
      </Button>
      <div className="navigation-scroll">
        <nav className="workspace-navigation" aria-label="Workspace navigation">
          <p className="nav-section-label">Workspace</p>
          {links.map(
            ({ label, icon: Icon, path: target, scope: targetScope }) => (
              <Button
                key={label}
                variant="ghost"
                className="nav-link"
                aria-current={
                  scope === targetScope && path === target ? 'page' : undefined
                }
                onClick={() => onNavigate(target, targetScope)}
              >
                <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
                <span>{label}</span>
              </Button>
            ),
          )}
          {roots.some((root) => root.root_type === 'tag') && (
            <>
              <p className="nav-section-label team-label">Team spaces</p>
              {roots
                .filter((root) => root.root_type === 'tag')
                .map((root) => (
                  <Button
                    key={root.id}
                    variant="ghost"
                    className="nav-link"
                    aria-current={path === root.path ? 'page' : undefined}
                    onClick={() => onNavigate(root.path)}
                  >
                    <Tags size={20} strokeWidth={1.75} aria-hidden="true" />
                    <span>{root.name}</span>
                  </Button>
                ))}
            </>
          )}
        </nav>
        <div className="navigation-bottom">
          <TestingEnvironments
            session={session}
            onUnauthorized={onUnauthorized}
          />
          <OrganizationSettings
            session={session}
            onUnauthorized={onUnauthorized}
          />
          <a
            href="https://docs.briefcase.teamofsilicons.com/"
            target="_blank"
            rel="noreferrer"
            className="nav-help"
          >
            Help & documentation <ArrowUpRight size={15} aria-hidden="true" />
          </a>
          {storage && (
            <div className="navigation-storage">
              <Accordion
                defaultOpen={-1}
                items={[
                  {
                    title: `Storage · ${bytes(storage.used_bytes)}`,
                    content: (
                      <UsageMeter
                        label="Storage"
                        unit="GiB"
                        decimals={1}
                        limit={storage.limit_bytes / 1024 ** 3}
                        segments={[
                          {
                            id: 'files',
                            label: 'Files',
                            value: storage.used_bytes / 1024 ** 3,
                          },
                        ]}
                      />
                    ),
                  },
                ]}
              />
            </div>
          )}
        </div>
      </div>
      <div className="member">
        <span className="avatar" aria-hidden="true">
          {session.actor.public_id
            .replace(/^[^:]+:/, '')
            .slice(0, 2)
            .toUpperCase()}
        </span>
        <span>
          <strong>{session.actor.public_id}</strong>
          <small>{session.actor.type}</small>
        </span>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Sign out"
          onClick={onSignOut}
        >
          <LogOut size={18} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
