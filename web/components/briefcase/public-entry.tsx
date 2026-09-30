/* eslint-disable next/no-img-element -- Shared images must retain the authenticated origin and cannot use a remote image optimizer. */
/* eslint-disable jsx-a11y/media-has-caption -- User-uploaded media has no supplied captions; do not fabricate a caption track. */
'use client';
import { useCallback, useEffect, useState } from 'react';
import {
  File,
  Folder,
  Download,
  ArrowRight,
  BriefcaseBusiness,
  ChevronRight,
  Link2,
  LoaderCircle,
  FileQuestion,
  ArrowUpRight,
  Music2,
  RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/registry/components/badge/badge';
import { EmptyState } from '@/registry/components/empty-state/empty-state';
import { Skeleton } from '@/registry/components/skeleton/skeleton';
import { AppearanceToggle } from './appearance';
import { ApiError, bytes } from '@/lib/api';
import { readTextPreview } from '@/lib/text-preview';
import { textFormat } from '@/lib/preview-document';
import { richPreview } from '@/lib/rich-preview';
import { fileLocation, readFileLocation } from '@/lib/file-location';

type PublicEntry = {
  id: string;
  name: string;
  path: string;
  entry_type: 'file' | 'folder';
  content_type: string | null;
  size: number | null;
};
type Page = { items: PublicEntry[]; next_cursor: string | null };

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
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [linkAttempt, setLinkAttempt] = useState(0);
  const [contentAttempt, setContentAttempt] = useState(0);
  const [contentLoading, setContentLoading] = useState(true);
  const [contentError, setContentError] = useState('');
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
        throw new ApiError(
          response.status === 404
            ? 'File not found.'
            : 'This link could not be opened. Try again.',
          response.status,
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
        if (!current?.path) throw new ApiError('File not found.', 404);
        setOrg(current.org);
        const item = await read<PublicEntry>(
          endpoint(current.path),
          abort.signal,
        );
        if (!abort.signal.aborted) setEntry(item);
      } catch (e) {
        if (!abort.signal.aborted) {
          setNotFound(e instanceof ApiError && e.status === 404);
          setError(
            e instanceof ApiError
              ? e.message
              : 'This link could not be opened. Try again.',
          );
        }
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => abort.abort();
  }, [read, linkAttempt]);
  useEffect(() => {
    if (!entry) return;
    const abort = new AbortController();
    const loadContent = async () => {
      setContentLoading(true);
      setContentError('');
      try {
        if (entry.entry_type === 'folder') {
          const page = await read<Page>(
            endpoint(entry.path, 'contents'),
            abort.signal,
          );
          if (!abort.signal.aborted) {
            setChildren(page.items);
            setCursor(page.next_cursor);
          }
        } else {
          const format = textFormat({ ...entry, render: null });
          if (format) {
            const excerpt = await readTextPreview(
              endpoint(entry.path, 'inline'),
              abort.signal,
              entry.size === 0,
              'omit',
            );
            const rendered = await richPreview(
              excerpt.text,
              format,
              abort.signal,
            );
            if (!abort.signal.aborted)
              setPreview({ ...rendered, truncated: excerpt.truncated });
          }
        }
      } catch {
        if (!abort.signal.aborted)
          setContentError(
            entry.entry_type === 'folder'
              ? 'Folder contents could not be loaded. Try again.'
              : 'The preview could not be loaded. Try again, or download the original file.',
          );
      } finally {
        if (!abort.signal.aborted) setContentLoading(false);
      }
    };
    void loadContent();
    return () => abort.abort();
  }, [entry, read, contentAttempt]);
  function retryContent() {
    setContentError('');
    setContentLoading(true);
    setContentAttempt((attempt) => attempt + 1);
  }
  const source = entry ? endpoint(entry.path, 'inline') : '';
  return (
    <div className="bc-entry-page bc-share-page">
      {testQuery() && (
        <aside className="testing-view-banner">
          Testing environment · Shared sandbox link
        </aside>
      )}
      <header className="bc-entry-header">
        {/* Full navigation clears a shared-link context. */}
        {/* eslint-disable-next-line next/no-html-link-for-pages */}
        <a className="bc-entry-brand" href="/" aria-label="Briefcase home">
          <span className="bc-product-mark">
            <BriefcaseBusiness size={20} aria-hidden="true" />
          </span>
          Briefcase
        </a>
        <div className="bc-entry-header-actions">
          <AppearanceToggle />
          <Button variant="outline" onClick={onSignIn}>
            {authenticated ? 'Open workspace' : 'Sign in'}{' '}
            <ArrowRight size={15} aria-hidden="true" />
          </Button>
        </div>
      </header>
      <main className="bc-share-main">
        {loading ? (
          <div className="bc-share-status" aria-busy="true">
            <LoaderCircle size={25} className="bc-spin" aria-hidden="true" />
            <output>Opening shared link…</output>
          </div>
        ) : error ? (
          <div className="bc-share-status bc-share-error" role="alert">
            <span className="bc-entry-heading-icon">
              <FileQuestion size={27} aria-hidden="true" />
            </span>
            <h1>
              {notFound ? 'File not found' : 'This link could not be opened'}
            </h1>
            <p>
              {notFound
                ? 'If this was shared with your account, sign in to open it.'
                : 'Check your connection and try opening this link again.'}
            </p>
            {notFound ? (
              <Button onClick={onSignIn}>
                {authenticated ? 'Open workspace' : 'Continue to sign in'}{' '}
                <ArrowRight size={16} aria-hidden="true" />
              </Button>
            ) : (
              <Button
                onClick={() => {
                  setLoading(true);
                  setError('');
                  setNotFound(false);
                  setLinkAttempt((attempt) => attempt + 1);
                }}
              >
                <RefreshCw size={16} aria-hidden="true" /> Retry opening link
              </Button>
            )}
          </div>
        ) : (
          entry && (
            <>
              <div className="bc-share-context">
                <Link2 size={14} aria-hidden="true" />
                <span>
                  Shared from <strong>{org}</strong>
                </span>
                <Badge className="bc-share-access" tone="neutral" size="sm">
                  View & download
                </Badge>
              </div>
              <section
                className="bc-share-card"
                aria-labelledby="shared-entry-title"
              >
                <header className="bc-share-heading">
                  <span
                    className={
                      'bc-share-entry-icon' +
                      (entry.entry_type === 'folder' ? ' is-folder' : '')
                    }
                  >
                    {entry.entry_type === 'folder' ? (
                      <Folder size={27} aria-hidden="true" />
                    ) : (
                      <File size={27} aria-hidden="true" />
                    )}
                  </span>
                  <div className="bc-share-entry-name">
                    <h1 id="shared-entry-title">{entry.name}</h1>
                    <p>
                      {entry.entry_type === 'folder'
                        ? 'Shared folder'
                        : bytes(entry.size)}
                      <span>Anyone with this link can view</span>
                    </p>
                  </div>
                  <Button
                    className="bc-share-download"
                    nativeButton={false}
                    render={
                      <a
                        href={endpoint(entry.path, 'attachment')}
                        aria-label={
                          entry.entry_type === 'folder'
                            ? 'Download folder'
                            : 'Download file'
                        }
                      />
                    }
                  >
                    <Download size={16} aria-hidden="true" />
                    {entry.entry_type === 'folder'
                      ? 'Download folder'
                      : 'Download'}
                  </Button>
                </header>
                {entry.entry_type === 'folder' ? (
                  <div className="bc-share-files">
                    {contentLoading ? (
                      <div className="bc-share-content-loading">
                        <Skeleton lines={4} label="Loading shared files" />
                      </div>
                    ) : contentError ? (
                      <div className="bc-share-content-error">
                        <p role="alert">{contentError}</p>
                        <Button variant="outline" onClick={retryContent}>
                          <RefreshCw size={16} aria-hidden="true" /> Retry
                          loading files
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div
                          className="bc-share-list-header"
                          aria-hidden="true"
                        >
                          <span>Name</span>
                          <span>Type</span>
                          <span>Size</span>
                          <span />
                        </div>
                        <ul aria-label={`Files in ${entry.name}`}>
                          {children.map((child) => (
                            <li key={child.id}>
                              <a
                                href={
                                  fileLocation(org, child.path) +
                                  (testQuery() ? '?' + testQuery() : '')
                                }
                              >
                                <span className="bc-share-child-name">
                                  <span
                                    className={
                                      'bc-share-child-icon' +
                                      (child.entry_type === 'folder'
                                        ? ' is-folder'
                                        : '')
                                    }
                                  >
                                    {child.entry_type === 'folder' ? (
                                      <Folder size={19} aria-hidden="true" />
                                    ) : (
                                      <File size={19} aria-hidden="true" />
                                    )}
                                  </span>
                                  <span>{child.name}</span>
                                </span>
                                <span className="bc-share-child-type">
                                  {child.entry_type === 'folder'
                                    ? 'Folder'
                                    : child.name.includes('.')
                                      ? child.name
                                          .split('.')
                                          .at(-1)
                                          ?.toLowerCase() + ' file'
                                      : 'File'}
                                </span>
                                <span className="bc-share-child-size">
                                  {child.entry_type === 'folder'
                                    ? 'Folder'
                                    : bytes(child.size)}
                                </span>
                                <ChevronRight size={15} aria-hidden="true" />
                              </a>
                            </li>
                          ))}
                        </ul>
                        {!children.length && (
                          <EmptyState
                            className="bc-share-empty"
                            icon={<Folder size={26} />}
                            title="This folder is empty"
                            description="Files added here will appear in this shared space."
                          />
                        )}
                        {pageError && (
                          <p className="bc-entry-error" role="alert">
                            {pageError}
                          </p>
                        )}
                        {cursor && (
                          <div className="bc-share-pagination">
                            <span>{children.length} items shown</span>
                            <Button
                              variant="outline"
                              disabled={loadingMore}
                              onClick={async () => {
                                setLoadingMore(true);
                                setPageError('');
                                try {
                                  const page = await read<Page>(
                                    endpoint(entry.path, 'contents', cursor),
                                  );
                                  setChildren((v) => [...v, ...page.items]);
                                  setCursor(page.next_cursor);
                                } catch (e) {
                                  setPageError(
                                    e instanceof Error
                                      ? e.message
                                      : 'Unable to load more. Try again.',
                                  );
                                } finally {
                                  setLoadingMore(false);
                                }
                              }}
                            >
                              {loadingMore ? (
                                <LoaderCircle
                                  size={15}
                                  className="bc-spin"
                                  aria-hidden="true"
                                />
                              ) : null}
                              {loadingMore ? 'Loading…' : 'Load more files'}
                            </Button>
                          </div>
                        )}
                        {entry.entry_type === 'folder' && (
                          <p className="bc-share-format-note">
                            Folder downloads include the shared contents as a
                            .tar.zst archive.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <div className="bc-share-preview-area">
                    {contentLoading ? (
                      <div className="bc-share-content-loading">
                        <Skeleton lines={5} label="Loading file preview" />
                      </div>
                    ) : contentError ? (
                      <EmptyState
                        className="bc-share-empty"
                        icon={<FileQuestion size={26} />}
                        title="Preview could not be loaded"
                        description={contentError}
                        action={
                          <Button variant="outline" onClick={retryContent}>
                            <RefreshCw size={16} aria-hidden="true" /> Retry
                            preview
                          </Button>
                        }
                      />
                    ) : entry.content_type?.startsWith('image/') ? (
                      <img
                        key={contentAttempt}
                        className="bc-share-preview"
                        src={source}
                        alt={entry.name}
                        onError={() =>
                          setContentError(
                            'Try again, or download the original file to open it.',
                          )
                        }
                      />
                    ) : entry.content_type?.startsWith('video/') ? (
                      <video
                        key={contentAttempt}
                        className="bc-share-preview"
                        controls
                        src={source}
                        aria-label={entry.name}
                        onError={() =>
                          setContentError(
                            'Try again, or download the original file to play it.',
                          )
                        }
                      />
                    ) : entry.content_type?.startsWith('audio/') ? (
                      <div className="bc-share-audio">
                        <Music2 size={36} aria-hidden="true" />
                        <audio
                          key={contentAttempt}
                          controls
                          src={source}
                          aria-label={entry.name}
                          onError={() =>
                            setContentError(
                              'Try again, or download the original file to play it.',
                            )
                          }
                        />
                      </div>
                    ) : preview ? (
                      <div className="bc-share-text-preview">
                        {preview.truncated && (
                          <p className="bc-share-preview-note">
                            Showing the first 1 MiB. Download for the complete
                            contents.
                          </p>
                        )}
                        {preview.note && (
                          <p className="bc-share-preview-note">
                            {preview.note}
                          </p>
                        )}
                        <iframe
                          className="bc-share-preview"
                          title={entry.name}
                          sandbox=""
                          referrerPolicy="no-referrer"
                          srcDoc={preview.document}
                        />
                      </div>
                    ) : entry.content_type === 'application/pdf' ? (
                      <iframe
                        className="bc-share-preview"
                        title={entry.name}
                        sandbox=""
                        src={source}
                      />
                    ) : (
                      <EmptyState
                        className="bc-share-empty"
                        icon={<File size={26} />}
                        title="No preview available"
                        description="Download this file to open it in its original format."
                      />
                    )}
                  </div>
                )}
              </section>
              <div className="bc-share-bottom-note">
                <BriefcaseBusiness size={15} aria-hidden="true" />
                <span>A little less searching. A little more together.</span>
                <a
                  href="https://docs.briefcase.teamofsilicons.com/"
                  target="_blank"
                  rel="noreferrer"
                >
                  About Briefcase <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              </div>
            </>
          )
        )}
      </main>
      <footer className="bc-entry-footer">
        <span>Briefcase by Team of Silicons</span>
        <span>Made for people & agents</span>
      </footer>
    </div>
  );
}
