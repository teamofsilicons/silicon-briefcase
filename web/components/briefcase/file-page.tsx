'use client';
/* eslint-disable next/no-img-element -- Preview URLs are cookie-protected and must bypass public image optimization. */

/**
 * A file's (or a folder's) own page, as the account site draws an item's page (an app, a Silicon): its folders above
 * the name in the page bar, Download and Share beside it, then tabs: Preview (with what the file is), Access (the link
 * and who it is shared with), Versions and Activity, each an h2 over a boxed list of rows.
 */
import { useEffect, useRef, useState } from 'react';
import {
  Download,
  Folder,
  History,
  Link as LinkIcon,
  Mail,
  Plus,
  Share2,
  Tag,
  User,
} from 'lucide-react';
import { Alert } from '@teamofsilicons/silicon-ui/alert';
import { Button } from '@teamofsilicons/silicon-ui/button';
import { ButtonLink } from '@teamofsilicons/silicon-ui/button-link';
import { Checkbox } from '@teamofsilicons/silicon-ui/checkbox';
import { CopyButton } from '@teamofsilicons/silicon-ui/copy-button';
import { Skeleton } from '@teamofsilicons/silicon-ui/skeleton';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@teamofsilicons/silicon-ui/tabs';
import { api, ApiError, browserUrl, bytes, date, type Entry } from '@/lib/api';
import { fileLocation } from '@/lib/file-location';
import { textPreview } from '@/lib/text-preview';
import { textFormat } from '@/lib/preview-document';
import { richPreview } from '@/lib/rich-preview';
import {
  Facts,
  Note,
  Page,
  PageBar,
  Row,
  RowBody,
  Section,
  Tile,
  type Crumb,
} from '@/components/shell/page';
import {
  EntryMenu,
  FileTile,
  format,
  kindOf,
  type FileAction,
} from './file-list';
import {
  DEFAULT_DURATION,
  DurationPicker,
  Lifetime,
  absoluteTime,
  durationMinutes,
  type Duration,
} from './lifetime';
import styles from './file-page.module.css';

type Version = {
  id: string;
  number: number;
  sha256: string | null;
  source: string;
  size: number;
  created_at: string;
  created_by: { id: string };
};
type Activity = {
  action: string;
  actor_type: string;
  actor_id: string;
  metadata: Record<string, unknown>;
  app_id: string | null;
  occurred_at: string;
};
type Grant = {
  id: string;
  principal: { type: string; id: string };
  access: string[];
  inherit: boolean;
  /** When an expiring share ends; absent for a permanent share. */
  expires_at?: string | null;
};
type LinkAccess = {
  can_manage: boolean;
  enabled: boolean;
  effective: boolean;
  inherited_from: string | null;
  url: string | null;
  /** When this entry's own expiring link stops working. */
  expires_at?: string | null;
};

export const ACCESS_WORDS: Record<string, string> = {
  read: 'View and download',
  write: 'Add files',
  update: 'Edit content',
  delete: 'Delete',
  manage_permissions: 'Manage sharing',
};

const accessWords = (access: string[]) =>
  access.map((value) => ACCESS_WORDS[value] || value).join(' · ');

function sentence(action: string) {
  const words = action
    .replace(/^entry\./, '')
    .replace(/\.v\d+$/, '')
    .replaceAll('_', ' ')
    .replaceAll('.', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function principalIcon(type: string) {
  const Icon = type === 'email' ? Mail : type === 'tag' ? Tag : User;
  return <Icon size={16} strokeWidth={2} />;
}

export default function FilePage({
  entry,
  org,
  crumbs,
  tab,
  onTab,
  reload,
  onShare,
  onAction,
  onChanged,
  notify,
  onUnauthorized,
  onSelfDestructed,
}: {
  entry: Entry;
  org: string;
  crumbs: Crumb[];
  tab: string;
  onTab: (tab: string) => void;
  /** Changes when something outside changed this entry (a new share). */
  reload: number;
  onShare: (entry: Entry) => void;
  onAction: (action: FileAction, entry: Entry) => void;
  /** This entry changed here (kept, a version restored): the workspace refreshes its copy. */
  onChanged: (entry: Entry, message?: string) => void;
  notify: (message: string) => void;
  onUnauthorized: () => void;
  onSelfDestructed: (entry: Entry) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<{
    id: string;
    document: string;
    note: string;
    truncated: boolean;
  } | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [versionCursor, setVersionCursor] = useState<string | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [logCursor, setLogCursor] = useState<string | null>(null);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [grantCursor, setGrantCursor] = useState<string | null>(null);
  const [linkAccess, setLinkAccess] = useState<LinkAccess | null>(null);
  // A chosen expiring time for the link: before it is on, or while changing it.
  const [linkExpiring, setLinkExpiring] = useState<Duration | null>(null);
  const [grantChange, setGrantChange] = useState<{
    id: string;
    duration: Duration;
  } | null>(null);
  const linkIntent = useRef<{
    id: string;
    action: string;
    operation: string;
  } | null>(null);
  const versionIntents = useRef(new Map<string, string>());

  const contentUrl = browserUrl('/browser/entries/' + entry.id + '/content');
  const downloadUrl =
    contentUrl + (contentUrl.includes('?') ? '&' : '?') + 'download=true';
  const canRead = entry.effective_access.includes('read');
  const canShare = entry.effective_access.includes('manage_permissions');

  function fail(e: unknown) {
    if (e instanceof ApiError && e.status === 401) {
      onUnauthorized();
      return;
    }
    setError(
      e instanceof Error ? e.message : 'The request could not be completed.',
    );
  }

  useEffect(() => {
    let current = true;
    const abort = new AbortController();
    // eslint-disable-next-line react/react-compiler -- Clear the previous entry's details before starting a cancellable request for the new one.
    setError('');
    setPreview(null);
    setVersions([]);
    setVersionCursor(null);
    setLogCursor(null);
    setLinkAccess(null);
    setLinkExpiring(null);
    setGrantChange(null);
    setGrants([]);
    setGrantCursor(null);
    setActivity([]);
    setLoading(true);
    const run = async () => {
      try {
        if (tab === 'versions') {
          const v = await api<{ items: Version[]; next_cursor: string | null }>(
            '/entries/' + entry.id + '/versions',
          );
          if (current) {
            setVersions(v.items);
            setVersionCursor(v.next_cursor);
          }
        } else if (tab === 'access') {
          const link = await api<LinkAccess>(
            '/entries/' + entry.id + '/link-access',
          );
          if (current) setLinkAccess(link);
          if (entry.effective_access.includes('manage_permissions')) {
            const g = await api<{ items: Grant[]; next_cursor: string | null }>(
              '/entries/' + entry.id + '/invitations',
            );
            if (current) {
              setGrants(g.items);
              setGrantCursor(g.next_cursor);
            }
          }
        } else if (tab === 'activity') {
          const a = await api<{
            items: Activity[];
            next_cursor: string | null;
          }>('/entries/' + entry.id + '/logs');
          if (current) {
            setActivity(a.items);
            setLogCursor(a.next_cursor);
          }
        } else if (
          entry.type === 'file' &&
          entry.effective_access.includes('read')
        ) {
          const kind = textFormat(entry);
          if (kind) {
            const excerpt = await textPreview(
              entry.id,
              abort.signal,
              entry.size === 0,
            );
            const rendered = await richPreview(
              excerpt.text,
              kind,
              abort.signal,
            );
            if (current)
              setPreview({
                id: entry.id,
                ...rendered,
                truncated: excerpt.truncated,
              });
          }
        }
      } catch (e) {
        if (current) {
          if (e instanceof ApiError && e.status === 401) onUnauthorized();
          else
            setError(
              e instanceof Error ? e.message : 'Unable to load details.',
            );
        }
      } finally {
        if (current) setLoading(false);
      }
    };
    void run();
    return () => {
      current = false;
      abort.abort();
    };
  }, [entry, tab, reload, onUnauthorized]);

  async function changeLink(change: { enabled: boolean; minutes?: number }) {
    const action = !change.enabled
      ? 'off'
      : change.minutes
        ? 'expiring:' + change.minutes
        : 'on';
    if (
      !linkIntent.current ||
      linkIntent.current.id !== entry.id ||
      linkIntent.current.action !== action
    )
      linkIntent.current = {
        id: entry.id,
        action,
        operation: crypto.randomUUID(),
      };
    setBusy(true);
    setError('');
    try {
      const result = await api<LinkAccess>(
        '/entries/' + entry.id + '/link-access',
        'PUT',
        {
          enabled: change.enabled,
          expires_in_minutes: change.minutes,
          operation_id: linkIntent.current.operation,
        },
      );
      setLinkAccess(result);
      setLinkExpiring(null);
      linkIntent.current = null;
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function refreshLink() {
    try {
      setLinkAccess(
        await api<LinkAccess>('/entries/' + entry.id + '/link-access'),
      );
    } catch (e) {
      fail(e);
    }
  }

  async function changeExpiring(
    grant: Grant,
    change: { minutes: number } | { permanent: true },
  ) {
    setBusy(true);
    setError('');
    try {
      const result = await api<Grant>(
        '/entries/' + entry.id + '/invitations/' + grant.id,
        'PATCH',
        {
          ...('minutes' in change
            ? { expires_in_minutes: change.minutes }
            : { permanent: true }),
          operation_id: crypto.randomUUID(),
        },
      );
      // Made permanent, a share can fold into the recipient's existing grant.
      setGrants((value) => {
        const next = value.map((g) => (g.id === grant.id ? result : g));
        return next.filter(
          (g, i) => next.findIndex((other) => other.id === g.id) === i,
        );
      });
      setGrantChange(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404)
        setGrants((value) => value.filter((g) => g.id !== grant.id));
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(grant: Grant) {
    setBusy(true);
    setError('');
    try {
      await api('/entries/' + entry.id + '/invitations/' + grant.id, 'DELETE', {
        operation_id: crypto.randomUUID(),
      });
      setGrants((v) => v.filter((g) => g.id !== grant.id));
      notify('Access removed.');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function keepFile() {
    setBusy(true);
    setError('');
    try {
      await api('/entries/' + entry.id + '/self-destruct', 'DELETE');
      onChanged(
        { ...entry, self_destruct_at: null },
        'Kept ' + entry.name + '. It will no longer self destruct.',
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // Its timer already stopped: show the file as it is now.
        const current = await api<Entry>('/entries/' + entry.id).catch(
          () => null,
        );
        if (current) onChanged(current);
      }
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function restoreVersion(version: Version) {
    const key = entry.id + ':' + version.id;
    let operation = versionIntents.current.get(key);
    if (!operation) {
      operation = crypto.randomUUID();
      versionIntents.current.set(key, operation);
    }
    setBusy(true);
    setError('');
    try {
      const restored = await api<Entry>(
        '/entries/' + entry.id + '/versions/' + version.id + '/restore',
        'POST',
        { operation_id: operation },
      );
      versionIntents.current.delete(key);
      onChanged(restored, 'Version ' + version.number + ' restored.');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function more<T>(
    path: string,
    cursor: string,
    apply: (page: { items: T[]; next_cursor: string | null }) => void,
  ) {
    setBusy(true);
    try {
      apply(
        await api<{ items: T[]; next_cursor: string | null }>(
          path + '?cursor=' + encodeURIComponent(cursor),
        ),
      );
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const kind = kindOf(entry);
  const pageAddress = () =>
    new URL(fileLocation(org, entry.path), location.origin).href;

  return (
    <>
      <PageBar
        crumbs={crumbs}
        title={entry.name}
        actions={
          <>
            {canRead && entry.type === 'file' ? (
              <ButtonLink href={downloadUrl} variant="secondary" size="sm">
                <Download size={16} strokeWidth={2} aria-hidden="true" />
                Download
              </ButtonLink>
            ) : null}
            {canShare ? (
              <Button size="sm" onClick={() => onShare(entry)}>
                <Share2 size={16} strokeWidth={2} aria-hidden="true" />
                Share
              </Button>
            ) : null}
            <EntryMenu
              entry={entry}
              inBin={false}
              trigger="more"
              onAction={(action, target) =>
                action === 'details'
                  ? onTab('activity')
                  : onAction(action, target)
              }
            />
          </>
        }
      />
      <Page>
        {entry.self_destruct_at ? (
          <div className={styles.callout}>
            <Alert tone="warning" title="This file self-destructs">
              <span className={styles.calloutBody}>
                <Lifetime
                  kind="self-destruct"
                  at={entry.self_destruct_at}
                  onElapsed={() => onSelfDestructed(entry)}
                />
                Briefcase deletes it for good on{' '}
                <strong>{absoluteTime(entry.self_destruct_at)}</strong>. It
                won’t go to the bin. Its uploader, organisation admins and
                owners can keep it.
              </span>
              <span className={styles.calloutAction}>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void keepFile()}
                >
                  Keep File
                </Button>
              </span>
            </Alert>
          </div>
        ) : null}
        <Tabs value={tab} onValueChange={onTab} className={styles.tabs}>
          <TabsList>
            <TabsTrigger value="preview">
              {entry.type === 'folder' ? 'About' : 'Preview'}
            </TabsTrigger>
            <TabsTrigger value="access">Access</TabsTrigger>
            {entry.type === 'file' ? (
              <TabsTrigger value="versions">Versions</TabsTrigger>
            ) : null}
            <TabsTrigger value="activity">Activity</TabsTrigger>
          </TabsList>
          {error ? (
            <div className={styles.error}>
              <Alert
                tone="danger"
                title="That did not work"
                onDismiss={() => setError('')}
              >
                {error}
              </Alert>
            </div>
          ) : null}
          <TabsContent value="preview">
            {entry.type === 'file' ? (
              <div data-sq="surface" className={styles.preview}>
                {!canRead ? (
                  <Note>You do not have permission to preview this file.</Note>
                ) : entry.render === 'image' ? (
                  // Cookie-protected originals must not be fetched by a public image optimizer.
                  // eslint-disable-next-line next/no-img-element
                  <img
                    className={styles.media}
                    src={contentUrl}
                    alt={entry.name}
                  />
                ) : entry.render === 'video' ? (
                  // Originals may contain embedded captions; do not fabricate an external caption track.
                  // eslint-disable-next-line jsx-a11y/media-has-caption
                  <video
                    className={styles.media}
                    aria-label={entry.name}
                    controls
                    preload="metadata"
                    src={contentUrl}
                  />
                ) : entry.render === 'audio' ? (
                  // eslint-disable-next-line jsx-a11y/media-has-caption -- Arbitrary uploaded audio does not include a supplied transcript.
                  <audio
                    aria-label={entry.name}
                    controls
                    preload="metadata"
                    src={contentUrl}
                  />
                ) : preview?.id === entry.id ? (
                  <>
                    <img
                      className={styles.previewImage}
                      src={browserUrl('/entries/' + entry.id + '/preview')}
                      alt={`${entry.name} preview`}
                    />
                    <div className={styles.document}>
                    {preview.truncated || preview.note ? (
                      <p className={styles.previewNote}>
                        {preview.truncated
                          ? 'Showing the first 1 MiB. Download the file for its complete contents. '
                          : ''}
                        {preview.note}
                      </p>
                    ) : null}
                    <iframe
                      title={`${entry.name} preview`}
                      sandbox=""
                      referrerPolicy="no-referrer"
                      srcDoc={preview.document}
                    />
                    </div>
                  </>
                ) : entry.content_type === 'application/pdf' ? (
                  <>
                    <img
                      className={styles.previewImage}
                      src={browserUrl('/entries/' + entry.id + '/preview')}
                      alt={`${entry.name} preview`}
                    />
                    <iframe
                      className={styles.frame}
                      title={entry.name}
                      sandbox=""
                      src={contentUrl}
                    />
                  </>
                ) : loading ? (
                  <Skeleton label="Loading the preview" lines={4} />
                ) : (
                  <>
                    <img
                      className={styles.previewImage}
                      src={browserUrl('/entries/' + entry.id + '/preview')}
                      alt={`${entry.name} preview`}
                    />
                    <div className={styles.noPreview}>
                      <FileTile entry={entry} />
                      <p>No inline renderer for this format. Download it to open it.</p>
                    </div>
                  </>
                )}
              </div>
            ) : null}
            <Section
              id="file-about"
              title={
                entry.type === 'folder'
                  ? 'About this folder'
                  : 'About this file'
              }
              bare
            >
              <Facts
                items={[
                  {
                    label: 'Kind',
                    value:
                      entry.type === 'folder'
                        ? 'Folder'
                        : `${kind.label} (${format(entry)})`,
                  },
                  ...(entry.type === 'file'
                    ? [{ label: 'Size', value: bytes(entry.size) }]
                    : []),
                  { label: 'Modified', value: date(entry.updated_at) },
                  {
                    label: 'Where',
                    value:
                      entry.path.split('/').slice(0, -1).join(' / ') ||
                      'Top level',
                  },
                  {
                    label: 'Owner',
                    value: entry.owner?.id ? (
                      <span className="mono">{entry.owner.id}</span>
                    ) : (
                      '—'
                    ),
                  },
                  {
                    label: 'Your access',
                    value: accessWords(entry.effective_access) || 'None',
                  },
                  {
                    label: 'Link',
                    value: (
                      <span className={styles.copyLine}>
                        <span className={styles.address}>
                          {fileLocation(org, entry.path)}
                        </span>
                        <CopyButton
                          value={
                            typeof location === 'undefined' ? '' : pageAddress()
                          }
                          label="Copy Link"
                          onCopied={() => notify('Link copied.')}
                        />
                      </span>
                    ),
                  },
                ]}
              />
            </Section>
          </TabsContent>
          <TabsContent value="access">
            {loading && !linkAccess ? (
              <div className={styles.loading}>
                <Skeleton label="Loading access" lines={3} avatar />
              </div>
            ) : null}
            {linkAccess ? (
              <Section
                id="file-link"
                title="Link sharing"
                description={
                  linkAccess.inherited_from
                    ? 'Access comes from a shared folder above this one. Change that folder to remove it.'
                    : undefined
                }
              >
                <Row
                  lead={
                    <Tile>
                      <LinkIcon />
                    </Tile>
                  }
                  title="Anyone with the link"
                  detail={
                    linkAccess.effective
                      ? 'Can view and download'
                      : 'Needs an account with access'
                  }
                  wide
                >
                  {linkAccess.enabled && linkAccess.expires_at ? (
                    <Lifetime
                      kind="expiring"
                      at={linkAccess.expires_at}
                      onElapsed={() => void refreshLink()}
                    />
                  ) : null}
                  {linkAccess.can_manage &&
                  linkAccess.enabled &&
                  linkAccess.expires_at ? (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => setLinkExpiring(DEFAULT_DURATION)}
                      >
                        Change Time
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => void changeLink({ enabled: true })}
                      >
                        Make Permanent
                      </Button>
                    </>
                  ) : null}
                  {linkAccess.can_manage ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={
                        busy ||
                        (!linkAccess.enabled &&
                          !!linkExpiring &&
                          durationMinutes(linkExpiring) === null)
                      }
                      onClick={() =>
                        void changeLink(
                          linkAccess.enabled
                            ? { enabled: false }
                            : {
                                enabled: true,
                                minutes: linkExpiring
                                  ? (durationMinutes(linkExpiring) ?? undefined)
                                  : undefined,
                              },
                        )
                      }
                    >
                      {linkAccess.enabled
                        ? 'Turn Off'
                        : linkExpiring
                          ? 'Turn On for a While'
                          : 'Turn On'}
                    </Button>
                  ) : null}
                </Row>
                {linkAccess.effective && linkAccess.url ? (
                  <Row
                    lead={<span className={styles.spacer} />}
                    title={
                      <a href={linkAccess.url} target="_blank" rel="noreferrer">
                        {linkAccess.url}
                      </a>
                    }
                    detail="The share link"
                  >
                    <CopyButton
                      value={linkAccess.url}
                      label="Copy"
                      onCopied={() => notify('Share link copied.')}
                    />
                  </Row>
                ) : null}
                {linkAccess.can_manage && !linkAccess.enabled ? (
                  <RowBody>
                    <Checkbox
                      checked={!!linkExpiring}
                      disabled={busy}
                      label="Expires after a while"
                      description="The link stops working by itself after this long."
                      onCheckedChange={(checked) =>
                        setLinkExpiring(checked ? DEFAULT_DURATION : null)
                      }
                    />
                    {linkExpiring ? (
                      <DurationPicker
                        id="link-expiring"
                        value={linkExpiring}
                        disabled={busy}
                        onChange={setLinkExpiring}
                      />
                    ) : null}
                  </RowBody>
                ) : null}
                {linkAccess.can_manage &&
                linkAccess.enabled &&
                linkAccess.expires_at &&
                linkExpiring ? (
                  <RowBody>
                    <form
                      className={styles.inlineForm}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const minutes = durationMinutes(linkExpiring);
                        if (minutes)
                          void changeLink({ enabled: true, minutes });
                      }}
                    >
                      <DurationPicker
                        id="link-expiring-change"
                        label="End the link this long from now"
                        value={linkExpiring}
                        disabled={busy}
                        onChange={setLinkExpiring}
                      />
                      <span className={styles.formActions}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => setLinkExpiring(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="submit"
                          size="sm"
                          disabled={
                            busy || durationMinutes(linkExpiring) === null
                          }
                        >
                          Set Time
                        </Button>
                      </span>
                    </form>
                  </RowBody>
                ) : null}
              </Section>
            ) : null}
            <Section
              id="file-people"
              title="People and teams"
              count={grants.length}
              description={
                entry.root_type === 'public'
                  ? 'Everyone in your organisation can read this. Shares below add more.'
                  : 'Access can also come from ownership, tags, a shared folder above, or organisation admins.'
              }
              actions={
                canShare ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onShare(entry)}
                  >
                    <Plus size={16} strokeWidth={2} aria-hidden="true" />
                    Invite
                  </Button>
                ) : undefined
              }
              bare={!grants.length}
            >
              {grants.length ? (
                grants.flatMap((grant) => [
                  <Row
                    key={grant.id}
                    lead={<Tile>{principalIcon(grant.principal.type)}</Tile>}
                    title={
                      <span className="mono">
                        {grant.principal.type}:{grant.principal.id}
                      </span>
                    }
                    detail={accessWords(grant.access)}
                    wide
                  >
                    {grant.expires_at ? (
                      <Lifetime
                        kind="expiring"
                        at={grant.expires_at}
                        onElapsed={() =>
                          setGrants((value) =>
                            value.filter((g) => g.id !== grant.id),
                          )
                        }
                      />
                    ) : null}
                    {canShare && grant.expires_at ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            setGrantChange({
                              id: grant.id,
                              duration: DEFAULT_DURATION,
                            })
                          }
                        >
                          Change Time
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void changeExpiring(grant, { permanent: true })
                          }
                        >
                          Make Permanent
                        </Button>
                      </>
                    ) : null}
                    {canShare ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => void revoke(grant)}
                      >
                        Remove
                      </Button>
                    ) : null}
                  </Row>,
                  grantChange?.id === grant.id ? (
                    <RowBody key={grant.id + ':change'}>
                      <form
                        className={styles.inlineForm}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const minutes = durationMinutes(grantChange.duration);
                          if (minutes) void changeExpiring(grant, { minutes });
                        }}
                      >
                        <DurationPicker
                          id={'expiring-' + grant.id}
                          label="End this share this long from now"
                          value={grantChange.duration}
                          disabled={busy}
                          onChange={(duration) =>
                            setGrantChange({ id: grant.id, duration })
                          }
                        />
                        <span className={styles.formActions}>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => setGrantChange(null)}
                          >
                            Cancel
                          </Button>
                          <Button
                            type="submit"
                            size="sm"
                            disabled={
                              busy ||
                              durationMinutes(grantChange.duration) === null
                            }
                          >
                            Set Time
                          </Button>
                        </span>
                      </form>
                    </RowBody>
                  ) : null,
                ])
              ) : !loading ? (
                <Note>
                  {canShare
                    ? 'Not shared with anyone directly yet.'
                    : 'Only people who manage sharing see who else has access.'}
                </Note>
              ) : (
                <span />
              )}
            </Section>
            {grantCursor ? (
              <div className={styles.more}>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void more<Grant>(
                      '/entries/' + entry.id + '/invitations',
                      grantCursor,
                      (page) => {
                        setGrants((value) => [...value, ...page.items]);
                        setGrantCursor(page.next_cursor);
                      },
                    )
                  }
                >
                  More People
                </Button>
              </div>
            ) : null}
          </TabsContent>
          {entry.type === 'file' ? (
            <TabsContent value="versions">
              {loading && !versions.length ? (
                <div className={styles.loading}>
                  <Skeleton label="Loading versions" lines={3} avatar />
                </div>
              ) : null}
              {versions.length ? (
                <Section
                  id="file-versions"
                  title="Versions"
                  count={versions.length}
                  description="Every version is kept. Restoring one makes it the newest version."
                >
                  {versions.map((version, index) => (
                    <Row
                      key={version.id}
                      lead={
                        <Tile>
                          <History />
                        </Tile>
                      }
                      title={
                        'Version ' +
                        version.number +
                        (index === 0 && !versionCursor ? ' · Current' : '')
                      }
                      detail={
                        <span title={version.sha256 ?? undefined}>
                          {bytes(version.size)} · {date(version.created_at)} ·{' '}
                          {version.source}
                          {version.sha256
                            ? ' · SHA-256 ' + version.sha256.slice(0, 12) + '…'
                            : ''}
                        </span>
                      }
                    >
                      {entry.effective_access.includes('update') &&
                      index > 0 ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => void restoreVersion(version)}
                        >
                          Restore
                        </Button>
                      ) : null}
                    </Row>
                  ))}
                </Section>
              ) : null}
              {versionCursor ? (
                <div className={styles.more}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void more<Version>(
                        '/entries/' + entry.id + '/versions',
                        versionCursor,
                        (page) => {
                          setVersions((v) => [...v, ...page.items]);
                          setVersionCursor(page.next_cursor);
                        },
                      )
                    }
                  >
                    Older Versions
                  </Button>
                </div>
              ) : null}
            </TabsContent>
          ) : null}
          <TabsContent value="activity">
            {loading && !activity.length ? (
              <div className={styles.loading}>
                <Skeleton label="Loading activity" lines={3} avatar />
              </div>
            ) : null}
            {activity.length ? (
              <Section
                id="file-activity"
                title="Activity"
                count={activity.length}
              >
                {activity.map((item, i) => (
                  <Row
                    key={i}
                    lead={
                      <Tile>
                        {entry.type === 'folder' ? <Folder /> : <History />}
                      </Tile>
                    }
                    title={sentence(item.action)}
                    detail={
                      <>
                        <span className="mono">
                          {item.actor_type}:{item.actor_id}
                        </span>
                        {item.app_id ? ' · ' + item.app_id : ''}
                      </>
                    }
                  >
                    <time
                      className={styles.time}
                      dateTime={item.occurred_at}
                      title={new Date(item.occurred_at).toLocaleString()}
                    >
                      {absoluteTime(item.occurred_at)}
                    </time>
                  </Row>
                ))}
              </Section>
            ) : !loading ? (
              <Section id="file-activity" title="Activity" bare>
                <Note>Nothing recorded yet.</Note>
              </Section>
            ) : null}
            {logCursor ? (
              <div className={styles.more}>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void more<Activity>(
                      '/entries/' + entry.id + '/logs',
                      logCursor,
                      (page) => {
                        setActivity((v) => [...v, ...page.items]);
                        setLogCursor(page.next_cursor);
                      },
                    )
                  }
                >
                  Older Activity
                </Button>
              </div>
            ) : null}
          </TabsContent>
        </Tabs>
      </Page>
    </>
  );
}
