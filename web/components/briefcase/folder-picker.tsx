'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Folder, LoaderCircle, Lock } from 'lucide-react';
import { Button } from '@teamofsilicons/silicon-ui/button';
import { Dialog, DialogContent } from '@teamofsilicons/silicon-ui/dialog';
import { api, type Entry, type Page } from '@/lib/api';
import {
  DialogActions,
  Note,
  RowButton,
  Section,
  Tile,
} from '@/components/shell/page';
import styles from './dialogs.module.css';

/** Browsing and choosing are separate: read-only folders can lead to writable children. */
export default function FolderPicker({
  title,
  description,
  initialPath = '',
  excludePath,
  chooseLabel = 'Choose This Folder',
  pendingLabel = 'Choosing…',
  onChoose,
  onClose,
}: {
  title: string;
  description: string;
  initialPath?: string;
  excludePath?: string;
  chooseLabel?: string;
  pendingLabel?: string;
  onChoose: (folder: Entry) => void | Promise<void>;
  onClose: () => void;
}) {
  const [path, setPath] = useState(initialPath);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [folder, setFolder] = useState<Entry | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [choiceError, setChoiceError] = useState('');
  const [choosing, setChoosing] = useState(false);
  const choicePending = useRef(false);
  const mounted = useRef(true);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    // eslint-disable-next-line react/react-compiler -- Start a cancellable external folder lookup when the requested destination changes.
    setBusy(true);
    setError('');
    const params = new URLSearchParams();
    if (path) params.set('path', path);
    if (nextCursor) params.set('cursor', nextCursor);
    void Promise.all([
      api<Page>('/entries?' + params),
      path
        ? api<Entry>('/resolve?path=' + encodeURIComponent(path))
        : Promise.resolve(null),
    ])
      .then(([page, parent]) => {
        if (!current) return;
        const folders = page.items.filter(
          (entry) =>
            entry.type === 'folder' &&
            (!excludePath ||
              (entry.path !== excludePath &&
                !entry.path.startsWith(excludePath + '/'))),
        );
        setEntries((previous) =>
          nextCursor ? [...previous, ...folders] : folders,
        );
        setFolder(parent);
        setCursor(page.next_cursor);
      })
      .catch((reason: unknown) => {
        if (current)
          setError(
            reason instanceof Error
              ? reason.message
              : 'Could not open this folder.',
          );
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [path, nextCursor, excludePath]);
  function browse(value: string) {
    if (choicePending.current) return;
    setChoiceError('');
    setPath(value);
    setNextCursor(null);
    setEntries([]);
    setFolder(null);
  }
  const writable =
    !!folder?.effective_access.includes('write') && path !== 'private';
  function choose() {
    if (!folder || !writable || busy || error || choicePending.current) return;
    choicePending.current = true;
    setChoosing(true);
    setChoiceError('');
    const failed = (reason: unknown) => {
      if (mounted.current)
        setChoiceError(
          reason instanceof Error
            ? reason.message
            : 'Could not complete this action. Please try again.',
        );
    };
    const finished = () => {
      choicePending.current = false;
      if (mounted.current) setChoosing(false);
    };
    try {
      // Invoke before creating a Promise: the upload chooser must open the
      // native file dialog synchronously inside this user's click.
      const result = onChoose(folder);
      void Promise.resolve(result).catch(failed).finally(finished);
    } catch (reason) {
      failed(reason);
      finished();
    }
  }
  const here = path ? path.split('/').join(' / ') : 'All spaces';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !choicePending.current) onClose();
      }}
    >
      <DialogContent
        title={title}
        description={description}
        className={styles.wide}
      >
        <div className={styles.pickerPath}>
          <Button
            variant="ghost"
            size="sm"
            disabled={!path || busy || choosing}
            aria-label="Parent folder"
            onClick={() => browse(path.split('/').slice(0, -1).join('/'))}
          >
            <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" />
          </Button>
          <span className={styles.pickerHere} title={here}>
            {here}
          </span>
        </div>
        <div className={styles.pickerList} aria-busy={busy || choosing}>
          {entries.length ? (
            <Section id="picker-folders" label="Folders here">
              {entries.map((entry) => (
                <RowButton
                  key={entry.id}
                  disabled={choosing}
                  onClick={() => browse(entry.path)}
                  lead={
                    <Tile tone="var(--file-folder)">
                      <Folder />
                    </Tile>
                  }
                  title={entry.name}
                  detail={
                    entry.effective_access.includes('write')
                      ? 'Can add files'
                      : 'Browse inside'
                  }
                />
              ))}
            </Section>
          ) : null}
          {busy ? (
            <p className={styles.pickerEmpty}>
              <LoaderCircle className="spin" size={16} aria-hidden="true" />{' '}
              Opening folders…
            </p>
          ) : null}
          {!busy && !entries.length && !error ? (
            <p className={styles.pickerEmpty}>No folders inside this one.</p>
          ) : null}
          {error ? <Note tone="danger">{error}</Note> : null}
          {cursor ? (
            <div className={styles.pickerMore}>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || choosing}
                onClick={() => setNextCursor(cursor)}
              >
                More Folders
              </Button>
            </div>
          ) : null}
        </div>
        {!busy && !writable ? (
          <p className={styles.pickerHelp}>
            <Lock size={14} strokeWidth={2} aria-hidden="true" /> Open a folder
            where you can add files.
          </p>
        ) : null}
        {choiceError ? <Note tone="danger">{choiceError}</Note> : null}
        <DialogActions>
          <Button variant="ghost" disabled={choosing} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!writable || busy || !!error || choosing}
            loading={choosing}
            onClick={choose}
          >
            {choosing ? pendingLabel : chooseLabel}
          </Button>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
