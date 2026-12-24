/* eslint-disable next/no-img-element -- Shared images must retain the authenticated origin and cannot use a remote image optimizer. */
/* eslint-disable jsx-a11y/media-has-caption -- User-uploaded media has no supplied captions; do not fabricate a caption track. */
'use client';

/**
 * A shared link, opened by anyone: the account site's frame without the section list (brand, then Sign in or Open
 * workspace at the end), the page bar with the file's name and Download, then its preview or, for a folder, its rows.
 */
import { useCallback, useEffect, useState } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { Alert } from '@teamofsilicons/silicon-ui/alert';
import { Button } from '@teamofsilicons/silicon-ui/button';
import { ButtonLink } from '@teamofsilicons/silicon-ui/button-link';
import { EmptyState } from '@teamofsilicons/silicon-ui/empty-state';
import { bytes } from '@/lib/api';
import { readTextPreview } from '@/lib/text-preview';
import { textFormat } from '@/lib/preview-document';
import { richPreview } from '@/lib/rich-preview';
import { fileLocation, readFileLocation } from '@/lib/file-location';
import { AppShell } from '@/components/shell/app-shell';
import {
  Banner,
  Lead,
  Note,
  Page,
  PageBar,
  RowLink,
  Section,
} from '@/components/shell/page';
import { FileTile, format } from './file-list';
import pageStyles from './file-page.module.css';
import styles from './workspace.module.css';

type PublicEntry = {
  id: string;
  name: string;
  path: string;
  entry_type: 'file' | 'folder';
  content_type: string | null;
  size: number | null;
};
type Listing = { items: PublicEntry[]; next_cursor: string | null };

const asEntry = (entry: PublicEntry) => ({
  name: entry.name,
  type: entry.entry_type,
  render: null,
  content_type: entry.content_type,
});

export default function PublicEntryView({
  onSignIn,
  authenticated = false,
}: {
  onSignIn: () => void;
  authenticated?: boolean;
}) {
  const [entry, setEntry] = useState<PublicEntry | null>(null),
    [children, setChildren] = useState<PublicEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true);
  const [org, setOrg] = useState('');
  const [preview, setPreview] = useState<{
    document: string;
    note: string;
    truncated: boolean;
  } | null>(null);
  const target = () => readFileLocation();
  // Preserve the selector from this share URL, including malformed/duplicate
  // values so the gateway rejects them instead of falling back to production.
  const testQuery = () => {
    if (typeof window === 'undefined') return '';
    const query = new URLSearchParams();
    new URLSearchParams(window.location.search)
      .getAll('test_environment')
      .forEach((id) => query.append('test_environment', id));
    return query.toString();
  };
  function endpoint(path: string, view = 'metadata', cursor?: string) {
    const current = target();
    return (
      '/browser/public?' +
      new URLSearchParams({
        org: current?.org || '',
        path,
        view,
        ...(cursor ? { cursor } : {}),
      }) +
      (testQuery() ? '&' + testQuery() : '')
    );
  }
  const read = useCallback(
    async function read<T>(url: string, signal?: AbortSignal): Promise<T> {
      const response = await fetch(url, {
        credentials: 'omit',
        signal,
        cache: 'no-store',
        redirect: 'error',
      });
      if (!response.ok) {
        if (response.status === 404 && authenticated) {
          onSignIn();
          throw new Error('Opening workspace…');
        }
        throw new Error(
          response.status === 404
            ? 'File not found.'
            : 'This link could not be opened. Try again.',
        );
      }
      return response.json() as Promise<T>;
    },
    [authenticated, onSignIn],
  );
  useEffect(() => {
    const abort = new AbortController();
    const load = async () => {
      try {
        const current = target();
        if (!current?.path) throw new Error('File not found.');
        setOrg(current.org);
        const item = await read<PublicEntry>(
          endpoint(current.path),
          abort.signal,
        );
        setEntry(item);
        if (item.entry_type === 'folder') {
          const page = await read<Listing>(
            endpoint(current.path, 'contents'),
            abort.signal,
          );
          setChildren(page.items);
          setCursor(page.next_cursor);
        } else {
          const kind = textFormat({ ...item, render: null });
          if (kind) {
            const excerpt = await readTextPreview(
              endpoint(item.path, 'inline'),
              abort.signal,
              item.size === 0,
              'omit',
            );
            const rendered = await richPreview(
              excerpt.text,
              kind,
              abort.signal,
            );
            if (!abort.signal.aborted)
              setPreview({ ...rendered, truncated: excerpt.truncated });
          }
        }
      } catch (e) {
        if (!abort.signal.aborted)
          setError(e instanceof Error ? e.message : 'File not found.');
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => abort.abort();
  }, [read]);
  const source = entry ? endpoint(entry.path, 'inline') : '';
  return (
    <AppShell
      brandHref="/"
      account={
        <Button variant="secondary" size="sm" onClick={onSignIn}>
          {authenticated ? 'Open Workspace' : 'Sign In'}
        </Button>
      }
    >
      {testQuery() ? (
        <Banner title="Testing environment">A shared sandbox link.</Banner>
      ) : null}
      {loading ? (
        <>
          <PageBar title="Shared link" />
          <Page>
            <Lead>
              <LoaderCircle className="spin" size={14} aria-hidden="true" />{' '}
              Opening the shared link…
            </Lead>
          </Page>
        </>
      ) : error ? (
        <>
          <PageBar title="Shared link" />
          <Page>
            <div className={styles.alert}>
              <Alert tone="danger" title={error}>
                Sign in if this was shared with your account.
              </Alert>
            </div>
          </Page>
        </>
      ) : entry ? (
        <>
          <PageBar
            title={entry.name}
            actions={
              <ButtonLink
                href={endpoint(entry.path, 'attachment')}
                variant={
                  entry.entry_type === 'folder' ? 'secondary' : 'primary'
                }
                size="sm"
              >
                <Download size={16} strokeWidth={2} aria-hidden="true" />
                Download{entry.entry_type === 'folder' ? ' (.tar.zst)' : ''}
              </ButtonLink>
            }
          />
          <Page>
            <Lead>
              Shared from <strong>{org}</strong>
              {entry.entry_type === 'file'
                ? ' · ' + format(asEntry(entry)) + ' · ' + bytes(entry.size)
                : ''}
              . Anyone with this link can view and download it.
            </Lead>
            {entry.entry_type === 'folder' ? (
              <>
                {children.length ? (
                  <Section
                    id="shared-contents"
                    title="Inside"
                    count={children.length}
                  >
                    {children.map((child) => (
                      <RowLink
                        key={child.id}
                        href={
                          fileLocation(org, child.path) +
                          (testQuery() ? '?' + testQuery() : '')
                        }
                        lead={<FileTile entry={asEntry(child)} />}
                        title={child.name}
                        detail={
                          child.entry_type === 'folder'
                            ? 'Folder'
                            : format(asEntry(child)) + ' · ' + bytes(child.size)
                        }
                      />
                    ))}
                  </Section>
                ) : (
                  <div className={styles.empty}>
                    <EmptyState
                      title="This folder is empty"
                      description="Nothing has been added to it yet."
                    />
                  </div>
                )}
                {cursor ? (
                  <div className={styles.listFoot}>
                    <span>{children.length} items</span>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={loading}
                      onClick={async () => {
                        setLoading(true);
                        try {
                          const page = await read<Listing>(
                            endpoint(entry.path, 'contents', cursor),
                          );
                          setChildren((v) => [...v, ...page.items]);
                          setCursor(page.next_cursor);
                        } catch (e) {
                          setError(
                            e instanceof Error
                              ? e.message
                              : 'Unable to load more.',
                          );
                        } finally {
                          setLoading(false);
                        }
                      }}
                    >
                      More Files
                    </Button>
                  </div>
                ) : null}
              </>
            ) : (
              <div data-sq="surface" className={pageStyles.preview}>
                {entry.content_type?.startsWith('image/') ? (
                  <img
                    className={pageStyles.media}
                    src={source}
                    alt={entry.name}
                  />
                ) : entry.content_type?.startsWith('video/') ? (
                  <video className={pageStyles.media} controls src={source} />
                ) : entry.content_type?.startsWith('audio/') ? (
                  <audio controls src={source} />
                ) : preview ? (
                  <div className={pageStyles.document}>
                    {preview.truncated || preview.note ? (
                      <p className={pageStyles.previewNote}>
                        {preview.truncated
                          ? 'Showing the first 1 MiB. Download for the complete contents. '
                          : ''}
                        {preview.note}
                      </p>
                    ) : null}
                    <iframe
                      title={entry.name}
                      sandbox=""
                      referrerPolicy="no-referrer"
                      srcDoc={preview.document}
                    />
                  </div>
                ) : entry.content_type === 'application/pdf' ? (
                  <iframe
                    className={pageStyles.frame}
                    title={entry.name}
                    sandbox=""
                    src={source}
                  />
                ) : (
                  <div className={pageStyles.noPreview}>
                    <FileTile entry={asEntry(entry)} />
                    <Note>
                      No preview for this format. Download it to open it.
                    </Note>
                  </div>
                )}
              </div>
            )}
          </Page>
        </>
      ) : null}
    </AppShell>
  );
}
