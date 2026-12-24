'use client';

/**
 * The signed-in workspace, in the account site's frame (components/shell): the top bar (brand, search, account menu),
 * the section list (sidebar.tsx) and the page box. A folder is a page of rows (file-list.tsx); a file is its own page
 * (file-page.tsx); Notifications and Settings are pages beside them. Uploads, sharing and moving keep their logic:
 * every write carries one operation id per logical action, and listings are generation-fenced against late replies.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type SubmitEvent,
} from 'react';
import {
  ArrowLeft,
  BookOpen,
  Folder,
  FolderPlus,
  Hourglass,
  LayoutGrid,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import { Alert } from '@teamofsilicons/silicon-ui/alert';
import { Button } from '@teamofsilicons/silicon-ui/button';
import { Checkbox } from '@teamofsilicons/silicon-ui/checkbox';
import { Dialog, DialogContent } from '@teamofsilicons/silicon-ui/dialog';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from '@teamofsilicons/silicon-ui/dropdown-menu';
import { EmptyState } from '@teamofsilicons/silicon-ui/empty-state';
import { Input } from '@teamofsilicons/silicon-ui/input';
import { Progress } from '@teamofsilicons/silicon-ui/progress';
import SegmentedControl from '@teamofsilicons/silicon-ui/segmented-control';
import { Select } from '@teamofsilicons/silicon-ui/select';
import { Skeleton } from '@teamofsilicons/silicon-ui/skeleton';
import { useToastStack } from '@teamofsilicons/silicon-ui/toast-stack';
import { UserMenu } from '@teamofsilicons/silicon-ui/user-menu';
import {
  api,
  browserUrl,
  returnToProduction,
  ApiError,
  type Entry,
  type Page as Listing,
  type BrowserSession,
} from '@/lib/api';
import { fileLocation, readFileLocation } from '@/lib/file-location';
import { useVisibleFilesTool } from '@/lib/use-visible-files-tool';
import { AppShell, usePhone } from '@/components/shell/app-shell';
import {
  Banner,
  DialogActions,
  Fields,
  Lead,
  Note,
  Page,
  PageBar,
  type Crumb,
} from '@/components/shell/page';
import FilePage from './file-page';
import { FileList, type FileAction } from './file-list';
import FolderPicker from './folder-picker';
import {
  DEFAULT_DURATION,
  DurationPicker,
  absoluteTime,
  durationMinutes,
  spokenDuration,
  type Duration,
} from './lifetime';
import { NotificationsPage, useInbox } from './notifications';
import SearchDialog from './search-dialog';
import SettingsPage from './settings-page';
import {
  SECTION_ICONS,
  Sidebar,
  type SectionKey,
  type SidebarSection,
} from './sidebar';
import dialogs from './dialogs.module.css';
import styles from './workspace.module.css';

type Scope =
  | 'files'
  | 'recent'
  | 'bin'
  | 'search'
  | 'notifications'
  | 'settings';
/** Scopes with an address of their own (`?view=`), so Back and a new tab land on them. */
const VIEWS = ['recent', 'bin', 'notifications', 'settings'] as const;
type Editor = {
  kind: 'folder' | 'rename' | 'move' | 'share';
  entry?: Entry;
  value: string;
  operation: string;
  parent?: string;
  rootType?: 'public' | 'private' | 'tag';
  tag?: string;
  /** An expiring share lasts this long, then only its own access ends. */
  expiring?: Duration;
};
type Recipient = 'email' | 'c' | 'si' | 'tag';
const RECIPIENTS: { value: Recipient; label: string }[] = [
  { value: 'email', label: 'Email address' },
  { value: 'c', label: 'Carbon ID' },
  { value: 'si', label: 'Silicon ID' },
  { value: 'tag', label: 'Team tag' },
];

function invalidateRequestGeneration(counter: { current: number }) {
  // Invalidate the latest asynchronous lookup. This is not a rendered DOM ref.
  counter.current += 1;
}

/** True when the event target is a text field, so global shortcuts never steal keys from typing. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  if (target.tagName !== 'INPUT') return false;
  return ![
    'button',
    'checkbox',
    'radio',
    'submit',
    'reset',
    'range',
    'color',
    'file',
  ].includes((target as HTMLInputElement).type);
}

export default function Workspace({
  session,
  onSignOut,
  onChooseOrganization,
}: {
  session: BrowserSession;
  onSignOut: () => void;
  onChooseOrganization: () => void;
}) {
  const actor = session.actor.public_id;
  const { toast } = useToastStack();
  const notify = useCallback(
    (title: string) => {
      toast({ type: 'success', title });
    },
    [toast],
  );
  const [scope, setScope] = useState<Scope>('files'),
    [path, setPath] = useState(''),
    [items, setItems] = useState<Entry[]>([]),
    [roots, setRoots] = useState<Entry[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const [search, setSearch] = useState(''),
    [searchOpen, setSearchOpen] = useState(false),
    [filter, setFilter] = useState(''),
    [advanced, setAdvanced] = useState(false),
    [selected, setSelected] = useState<Entry | null>(null),
    [tab, setTab] = useState('preview'),
    [detailReload, setDetailReload] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null),
    [confirm, setConfirm] = useState<Entry | null>(null),
    [working, setWorking] = useState(false),
    [dialogError, setDialogError] = useState(''),
    [rights, setRights] = useState<string[]>(['read']);
  const [selfDestructUpload, setSelfDestructUpload] = useState<{
    file: File | null;
    duration: Duration;
  } | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null),
    [retryUpload, setRetryUpload] = useState(false);
  useEffect(() => {
    if (uploadProgress === null && !retryUpload) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [uploadProgress, retryUpload]);
  const [routeLoading, setRouteLoading] = useState(true),
    [missingPath, setMissingPath] = useState<string | null>(null),
    [locationError, setLocationError] = useState(''),
    [parent, setParent] = useState<Entry | null>(null);
  const [navigation, setNavigation] = useState(0);
  const [view, setView] = useState<'grid' | 'list'>('list');
  const [dragging, setDragging] = useState(false);
  const [destination, setDestination] = useState<{
    files: File[];
    move?: Entry;
    moveOperations?: Map<string, string>;
  } | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [uploadRejected, setUploadRejected] = useState(false);
  const uploadXhr = useRef<XMLHttpRequest | null>(null);
  const uploadLive = useRef(true);
  const [uploadCount, setUploadCount] = useState(0);
  const [recipientType, setRecipientType] = useState<Recipient>('email');
  const searchReturn = useRef({ path: '', scope: 'files' as Scope });
  const dragDepth = useRef(0);
  const uploadQueue = useRef<{ file: File; parent: string }[]>([]);
  const uploadTarget = useRef<string | null>(null);
  const refreshCurrent = useRef<() => Promise<void>>(async () => {});
  const inbox = useInbox(onSignOut);
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem('briefcase-file-view');
    } catch {
      stored = null;
    }
    // eslint-disable-next-line react/react-compiler -- Restore a local presentation preference after hydration.
    if (stored === 'list' || stored === 'grid') setView(stored);
  }, []);
  function chooseView(next: 'grid' | 'list') {
    setView(next);
    try {
      localStorage.setItem('briefcase-file-view', next);
    } catch {
      // A private window may refuse storage; the choice still holds for this visit.
    }
  }
  useVisibleFilesTool({
    org: session.org,
    path,
    scope,
    items,
    busy: loading || routeLoading,
    unavailable: !!error || !!locationError || !!missingPath,
  });
  const routeGeneration = useRef(0),
    binRestoreIntents = useRef(new Map<string, string>());
  const fileInput = useRef<HTMLInputElement>(null),
    uploadIntent = useRef<{
      file: File;
      parent: string;
      operation: string;
      selfDestruct?: number;
    } | null>(null),
    generation = useRef(0);
  useEffect(() => {
    uploadLive.current = true;
    return () => {
      uploadLive.current = false;
      uploadQueue.current = [];
      const xhr = uploadXhr.current;
      if (xhr) {
        xhr.onload = null;
        xhr.onerror = null;
        xhr.ontimeout = null;
        xhr.upload.onprogress = null;
        xhr.abort();
      }
    };
  }, []);
  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) {
        onSignOut();
        return;
      }
      setError(
        e instanceof Error ? e.message : 'The request could not be completed.',
      );
    },
    [onSignOut],
  );
  // Actions inside a dialog report there, beside what they change.
  function dialogFail(e: unknown) {
    if (e instanceof ApiError && e.status === 401) {
      onSignOut();
      return;
    }
    setDialogError(
      e instanceof Error ? e.message : 'The request could not be completed.',
    );
  }
  const resolveLocation = useCallback(async () => {
    const ticket = ++routeGeneration.current;
    generation.current++;
    setRouteLoading(true);
    setItems([]);
    setCursor(null);
    setParent(null);
    setSelected(null);
    setMissingPath(null);
    setLocationError('');
    setScope('files');
    setFilter('');
    let target: ReturnType<typeof readFileLocation> = null;
    try {
      target = readFileLocation();
      if (target && target.org !== session.org) {
        setLocationError(
          'This link belongs to another organisation. Sign out and sign in to ' +
            target.org +
            ' to open it.',
        );
        return;
      }
      if (!target?.path) {
        setPath('');
        const asked = new URLSearchParams(location.search).get('view');
        const known = VIEWS.find((value) => value === asked);
        if (known) setScope(known);
        return;
      }
      const entry = await api<Entry>(
        '/resolve?path=' + encodeURIComponent(target.path),
      );
      if (ticket !== routeGeneration.current) return;
      if (entry.type === 'folder') setPath(entry.path);
      else {
        setPath(entry.path.split('/').slice(0, -1).join('/'));
        setSelected(entry);
        setTab('preview');
      }
    } catch (e) {
      if (ticket !== routeGeneration.current) return;
      if (e instanceof ApiError && e.status === 404 && target?.path) {
        setMissingPath(target.path);
        setPath('');
      } else {
        setLocationError(e instanceof Error ? e.message : 'File not found.');
        if (e instanceof ApiError && e.status === 401) onSignOut();
      }
    } finally {
      if (ticket === routeGeneration.current) {
        setRouteLoading(false);
        setLoading(false);
        setNavigation((value) => value + 1);
      }
    }
  }, [session.org, onSignOut]);
  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- Synchronize browser navigation with a cancellable SDK lookup; stable dependencies prevent a render loop.
    void resolveLocation();
    const back = () => {
      void resolveLocation();
    };
    window.addEventListener('popstate', back);
    return () => {
      invalidateRequestGeneration(routeGeneration);
      window.removeEventListener('popstate', back);
    };
  }, [resolveLocation]);
  const load = useCallback(
    async (next?: string) => {
      if (routeLoading || missingPath || locationError) return;
      const ticket = ++generation.current;
      if (scope === 'notifications' || scope === 'settings') {
        setItems([]);
        setCursor(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError('');
      try {
        let data: Listing;
        if (scope === 'search') {
          const result = await api<{ entry: Entry }[]>(
            '/search?q=' + encodeURIComponent(search),
          );
          data = { items: result.map((r) => r.entry), next_cursor: null };
        } else if (scope === 'bin')
          data = await api<Listing>(
            '/bin' + (next ? '?cursor=' + encodeURIComponent(next) : ''),
          );
        else {
          const p = new URLSearchParams();
          if (path) p.set('path', path);
          if (scope === 'recent') p.set('filter', 'last:20 sort:newest');
          else if (filter) p.set('filter', filter);
          if (next) p.set('cursor', next);
          const [page, folder] = await Promise.all([
            api<Listing>('/entries?' + p),
            path
              ? api<Entry>('/resolve?path=' + encodeURIComponent(path))
              : Promise.resolve(null),
          ]);
          data = page;
          if (ticket === generation.current) setParent(folder);
        }
        if (ticket === generation.current) {
          const listedItems = data.items;
          setItems((previous) =>
            next ? [...previous, ...listedItems] : listedItems,
          );
          setCursor(data.next_cursor);
        }
      } catch (e) {
        if (ticket === generation.current) fail(e);
      } finally {
        if (ticket === generation.current) setLoading(false);
      }
    },
    [
      scope,
      path,
      search,
      filter,
      fail,
      routeLoading,
      missingPath,
      locationError,
    ],
  );
  useEffect(() => {
    refreshCurrent.current = load;
  }, [load]);
  useEffect(() => {
    // eslint-disable-next-line react/react-compiler -- Set pending state when starting an external listing request; response writes are generation-fenced.
    void load();
  }, [load, navigation]);
  useEffect(() => {
    api<Listing>('/entries')
      .then((p) => setRoots(p.items))
      .catch(fail);
  }, [fail]);
  function addressOf(p: string, s: Scope) {
    const base = fileLocation(session.org, p);
    return (VIEWS as readonly string[]).includes(s)
      ? base + '?view=' + s
      : base;
  }
  function navigate(p: string, s: Scope = 'files') {
    setAdvanced(false);
    setNavigation((value) => value + 1);
    routeGeneration.current++;
    generation.current++;
    setRouteLoading(false);
    setMissingPath(null);
    setLocationError('');
    setError('');
    setItems([]);
    setCursor(null);
    setParent(null);
    setPath(p);
    setScope(s);
    setSelected(null);
    setFilter('');
    history.pushState(null, '', addressOf(p, s));
    document.getElementById('main')?.scrollTo({ top: 0 });
  }
  /** Leave a file's page for its folder, without a new history entry. */
  function leaveFile() {
    setSelected(null);
    history.replaceState(null, '', addressOf(path, scope));
  }
  async function refreshed(message: string) {
    notify(message);
    await load();
  }
  function open(entry: Entry) {
    if (entry.type === 'folder' && scope !== 'bin') {
      navigate(entry.path);
      return;
    }
    setSelected(entry);
    setTab('preview');
    if (scope !== 'bin')
      history.pushState(null, '', fileLocation(session.org, entry.path));
    document.getElementById('main')?.scrollTo({ top: 0 });
  }
  function edit(kind: Editor['kind'], entry?: Entry) {
    setRecipientType('email');
    setRights(['read']);
    setDialogError('');
    setEditor({
      kind,
      entry,
      value: kind === 'rename' ? entry?.name || '' : '',
      operation: crypto.randomUUID(),
      parent: kind === 'folder' ? path : undefined,
      rootType: kind === 'folder' && !path ? 'private' : undefined,
    });
  }
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!editor) return;
    setWorking(true);
    setDialogError('');
    try {
      let created: Entry | undefined;
      if (editor.kind === 'folder')
        created = await api<Entry>('/entries', 'POST', {
          name: editor.value,
          parent: editor.parent,
          root_type: editor.rootType,
          tag: editor.rootType === 'tag' ? editor.tag : undefined,
          operation_id: editor.operation,
        });
      if (editor.kind === 'rename')
        await api('/entries/' + editor.entry!.id, 'PATCH', {
          name: editor.value,
          operation_id: editor.operation,
        });
      if (editor.kind === 'move') {
        const target = await api<Entry>(
          '/resolve?path=' + encodeURIComponent(editor.value),
        );
        if (target.type !== 'folder')
          throw new Error('Choose a destination folder.');
        await api('/entries/' + editor.entry!.id, 'PATCH', {
          parent_id: target.id,
          operation_id: editor.operation,
        });
      }
      if (editor.kind === 'share') {
        const expiring = editor.expiring
          ? durationMinutes(editor.expiring)
          : undefined;
        if (expiring === null)
          throw new Error('Choose a time between 1 minute and 30 days.');
        const recipient = /^(c|si|email|tag):/.test(editor.value.trim())
          ? editor.value.trim()
          : recipientType + ':' + editor.value.trim();
        const [type, ...name] = recipient.split(':');
        if (!['c', 'si', 'email', 'tag'].includes(type) || !name.join(':'))
          throw new Error('Use c:ID, si:ID, email:address, or tag:tag.');
        await api('/entries/' + editor.entry!.id + '/invitations', 'POST', {
          principal: {
            type: type === 'c' ? 'carbon' : type === 'si' ? 'silicon' : type,
            id: type === 'c' || type === 'si' ? recipient : name.join(':'),
          },
          // An expiring share only ever lets people view and download.
          access: expiring ? ['read'] : rights,
          expires_in_minutes: expiring,
          operation_id: editor.operation,
          inherit: editor.entry!.type === 'folder',
        });
      }
      setEditor(null);
      const onItsPage = !!selected && selected.id === editor.entry?.id;
      if (editor.kind === 'share' && onItsPage) {
        // Stay on the file's page; its Access tab reloads to show the new share.
        setDetailReload((value) => value + 1);
        await refreshed('Shared ' + editor.entry!.name + '.');
        return;
      }
      if (editor.kind === 'rename' && onItsPage) {
        const renamed = await api<Entry>('/entries/' + editor.entry!.id).catch(
          () => null,
        );
        if (renamed) {
          setSelected(renamed);
          history.replaceState(
            null,
            '',
            fileLocation(session.org, renamed.path),
          );
        } else leaveFile();
        await refreshed('Renamed to ' + editor.value + '.');
        return;
      }
      if (selected) leaveFile();
      if (created && editor.parent === '') {
        navigate(created.path.split('/').slice(0, -1).join('/'));
        notify('Created ' + created.name + '.');
        return;
      }
      await refreshed(
        editor.kind === 'share'
          ? 'Shared ' + editor.entry!.name + '.'
          : editor.kind === 'folder'
            ? 'Created ' + editor.value + '.'
            : 'Saved.',
      );
    } catch (e) {
      dialogFail(e);
    } finally {
      setWorking(false);
    }
  }
  async function remove() {
    if (!confirm) return;
    setWorking(true);
    setDialogError('');
    try {
      await api('/entries/' + confirm.id, 'DELETE');
      setConfirm(null);
      if (selected) leaveFile();
      await refreshed(
        confirm.self_destruct_at
          ? 'Deleted ' + confirm.name + ' for good.'
          : 'Moved ' +
              confirm.name +
              ' to the bin. You can restore it for 45 days.',
      );
    } catch (e) {
      dialogFail(e);
    } finally {
      setWorking(false);
    }
  }
  async function restore(entry: Entry) {
    if (working) return;
    // Retain the identity even after success: a failed listing refresh can
    // leave the old Bin row visible. A later deletion gets a distinct identity.
    const cycle = entry.id + ':' + entry.deleted_at;
    let operation = binRestoreIntents.current.get(cycle);
    if (!operation) {
      operation = crypto.randomUUID();
      binRestoreIntents.current.set(cycle, operation);
    }
    setWorking(true);
    try {
      await api('/bin/' + entry.id + '/restore', 'POST', {
        operation_id: operation,
      });
      await refreshed('Restored ' + entry.name + '.');
    } catch (e) {
      fail(e);
    } finally {
      setWorking(false);
    }
  }
  async function upload(
    file?: File,
    selfDestruct?: number,
    targetPath?: string,
  ) {
    if (file)
      uploadIntent.current = {
        file,
        parent: targetPath ?? uploadTarget.current ?? path,
        operation: crypto.randomUUID(),
        selfDestruct,
      };
    const intent = uploadIntent.current;
    if (!intent || !uploadLive.current) return;
    setUploadError('');
    setUploadRejected(false);
    setUploadName(intent.file.name);
    setUploadCount(uploadQueue.current.length + 1);
    setUploadProgress(0);
    setRetryUpload(false);
    setError('');
    const p = new URLSearchParams({
      parent: intent.parent,
      name: intent.file.name,
      content_type: intent.file.type || 'application/octet-stream',
      operation_id: intent.operation,
    });
    if (intent.selfDestruct)
      p.set('self_destruct_minutes', String(intent.selfDestruct));
    const xhr = new XMLHttpRequest();
    uploadXhr.current = xhr;
    xhr.open('POST', browserUrl('/browser/upload?' + p));
    xhr.setRequestHeader('X-Briefcase-Browser', '1');
    xhr.setRequestHeader('X-Briefcase-Organization', session.org);
    xhr.timeout = 1800000;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable)
        setUploadProgress(Math.round((e.loaded / e.total) * 100));
    };
    const failed = (message: string, rejected = false) => {
      if (!uploadLive.current) return;
      setUploadProgress(null);
      setRetryUpload(true);
      setUploadError(message);
      setUploadRejected(rejected);
    };
    xhr.onerror = () =>
      failed(
        'The upload response was lost. Retry this same upload to recover its result.',
      );
    xhr.ontimeout = () =>
      failed(
        'The upload timed out. Retry this same upload to recover its result.',
      );
    xhr.onload = () => {
      if (!uploadLive.current) return;
      if (xhr.status === 401) {
        onSignOut();
        return;
      }
      let result;
      try {
        result = JSON.parse(xhr.responseText);
      } catch {
        failed('Unable to read the upload result. Retry the same upload.');
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const message = result.error?.message || 'Upload failed.';
        const rejectedConflict =
          xhr.status === 409 &&
          (message.startsWith('Self destruct only applies to new files') ||
            message.startsWith('The destination changed during upload'));
        failed(
          message,
          rejectedConflict ||
            [400, 403, 404, 413, 415, 422].includes(xhr.status),
        );
        return;
      }
      uploadIntent.current = null;
      const next = uploadQueue.current.shift();
      if (next) void upload(next.file, undefined, next.parent);
      else {
        setUploadProgress(null);
        setUploadCount(0);
        uploadTarget.current = null;
      }
      void refreshCurrent.current();
      notify(
        'Uploaded ' +
          intent.file.name +
          (result.self_destruct_at
            ? '. It will be deleted for good on ' +
              absoluteTime(result.self_destruct_at)
            : '') +
          '.',
      );
    };
    xhr.send(intent.file);
  }
  // The file is already gone upstream; drop it rather than offer dead actions.
  function selfDestructed(entry: Entry) {
    setItems((value) => value.filter((item) => item.id !== entry.id));
    if (selected?.id === entry.id) {
      leaveFile();
      notify(entry.name + ' self-destructed and was deleted for good.');
    }
  }
  const canUpload =
    scope === 'files' &&
    !routeLoading &&
    !loading &&
    !missingPath &&
    !locationError &&
    !!path &&
    path !== 'private' &&
    !!parent?.effective_access.includes('write');
  const uploadBusy = uploadProgress !== null || retryUpload;
  function beginUpload(files: File[], target?: string) {
    if (!files.length || uploadBusy || uploadIntent.current) return;
    if (!target && !canUpload) {
      setDestination({ files });
      return;
    }
    const parentPath = target ?? path;
    uploadQueue.current = files
      .slice(1)
      .map((file) => ({ file, parent: parentPath }));
    void upload(files[0], undefined, parentPath);
  }
  function chooseFiles() {
    if (canUpload) {
      uploadTarget.current = path;
      fileInput.current?.click();
    } else setDestination({ files: [] });
  }
  function searchFiles(query: string) {
    if (scope !== 'search') searchReturn.current = { path, scope };
    navigate('', 'search');
    setSearch(query);
  }
  function leaveSearch() {
    setSearch('');
    navigate(searchReturn.current.path, searchReturn.current.scope);
  }
  function fileAction(action: FileAction, entry: Entry) {
    if (action === 'download')
      window.location.assign(
        browserUrl('/browser/entries/' + entry.id + '/content?download=true'),
      );
    else if (action === 'delete') {
      setDialogError('');
      setConfirm(entry);
    } else if (action === 'restore') void restore(entry);
    else if (action === 'details') {
      setSelected(entry);
      setTab('activity');
      if (entry.type === 'file')
        history.pushState(null, '', fileLocation(session.org, entry.path));
    } else if (action === 'move')
      setDestination({ files: [], move: entry, moveOperations: new Map() });
    else edit(action, entry);
  }
  /** The workspace now shows this entry as it is (kept, a version restored). */
  function entryChanged(entry: Entry, message?: string) {
    setSelected(entry);
    setItems((value) =>
      value.map((item) => (item.id === entry.id ? entry : item)),
    );
    if (message) notify(message);
    void refreshCurrent.current();
  }
  // Self destruct is refused for a new version of a file already listed here.
  const selfDestructName = selfDestructUpload?.file?.name.trim();
  const selfDestructClash =
    !!selfDestructName &&
    items.some(
      (item) => item.type === 'file' && item.name === selfDestructName,
    );
  const canCreateFolder =
    canUpload ||
    (scope === 'files' &&
      !path &&
      !routeLoading &&
      !loading &&
      !missingPath &&
      !locationError);
  // Multiple top-level folders may share one IAM tag boundary.
  const writableTags = [
    ...new Map(
      roots
        .filter(
          (root) =>
            root.root_type === 'tag' &&
            root.tag &&
            root.effective_access.includes('write'),
        )
        .map((root) => [root.tag, root]),
    ).values(),
  ];

  // Sections: where each lives and how it is found from where you are.
  const privateRoot = 'private/' + actor;
  const tagRoots = roots.filter((root) => root.root_type === 'tag');
  const files: SidebarSection[] = [
    {
      key: 'files',
      label: 'All files',
      href: addressOf('', 'files'),
      icon: SECTION_ICONS.files,
    },
    {
      key: 'recent',
      label: 'Recent',
      href: addressOf('', 'recent'),
      icon: SECTION_ICONS.recent,
    },
    {
      key: 'public',
      label: 'Public',
      href: addressOf('public', 'files'),
      icon: SECTION_ICONS.public,
    },
    {
      key: 'private',
      label: 'Private',
      href: addressOf(privateRoot, 'files'),
      icon: SECTION_ICONS.private,
    },
  ];
  const spaces: SidebarSection[] = tagRoots.map((root) => ({
    key: `space:${root.path}`,
    label: root.name,
    href: addressOf(root.path, 'files'),
    icon: SECTION_ICONS.space,
  }));
  const more: SidebarSection[] = [
    {
      key: 'notifications',
      label: 'Notifications',
      href: addressOf('', 'notifications'),
      icon: SECTION_ICONS.notifications,
    },
    {
      key: 'bin',
      label: 'Bin',
      href: addressOf('', 'bin'),
      icon: SECTION_ICONS.bin,
    },
    {
      key: 'settings',
      label: 'Settings',
      href: addressOf('', 'settings'),
      icon: SECTION_ICONS.settings,
    },
  ];
  const within = (prefix: string) =>
    path === prefix || path.startsWith(prefix + '/');
  const active: SectionKey | undefined =
    scope === 'files'
      ? within('public')
        ? 'public'
        : within(privateRoot)
          ? 'private'
          : (spaces.find((space) => within(space.key.slice(6)))?.key ?? 'files')
      : scope === 'search'
        ? undefined
        : scope;
  function go(key: SectionKey) {
    if (key === 'files') navigate('');
    else if (key === 'public') navigate('public');
    else if (key === 'private') navigate(privateRoot);
    else if (key.startsWith('space:')) navigate(key.slice(6));
    else navigate('', key as Scope);
  }
  const goRef = useRef(go);
  useEffect(() => {
    goRef.current = go;
  });
  // ⌘K opens search; 1 to 7 jump to sections (never while typing or with a layer open).
  useEffect(() => {
    const shortcuts: SectionKey[] = [
      'files',
      'recent',
      'public',
      'private',
      'notifications',
      'bin',
      'settings',
    ];
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        setSearchOpen((value) => !value);
        return;
      }
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.repeat ||
        isTypingTarget(event.target)
      )
        return;
      const layers = document.querySelectorAll(
        "[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']",
      );
      if ([...layers].some((layer) => layer.getClientRects().length > 0))
        return;
      const index = Number(event.key) - 1;
      if (!(index >= 0 && index < shortcuts.length)) return;
      event.preventDefault();
      goRef.current(shortcuts[index]);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  /** A folder path as the crumbs above a title: All files, then each folder, with the private root named Private. */
  function trail(of: string): Crumb[] {
    const parts = of.split('/').filter(Boolean);
    const crumbs: Crumb[] = [];
    let index = 0;
    if (parts[0] === 'private' && parts[1] === actor) {
      crumbs.push({ label: 'Private', ...crumbTo(privateRoot) });
      index = 2;
    } else if (parts[0] === 'public') {
      crumbs.push({ label: 'Public', ...crumbTo('public') });
      index = 1;
    }
    for (; index < parts.length; index++)
      crumbs.push({
        label: parts[index],
        ...crumbTo(parts.slice(0, index + 1).join('/')),
      });
    return crumbs;
  }
  function crumbTo(to: string) {
    return {
      href: addressOf(to, 'files'),
      onClick: (event: MouseEvent<HTMLElement>) => {
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey
        )
          return;
        event.preventDefault();
        navigate(to);
      },
    };
  }
  const allFiles: Crumb = { label: 'All files', ...crumbTo('') };

  const folderTrail = trail(path);
  const title =
    scope === 'bin'
      ? 'Bin'
      : scope === 'recent'
        ? 'Recent'
        : scope === 'search'
          ? 'Search results'
          : folderTrail.at(-1)?.label || 'All files';
  const folders = items.filter((item) => item.type === 'folder');
  const plainFiles = items.filter((item) => item.type === 'file');
  const hrefFor = (entry: Entry) => fileLocation(session.org, entry.path);
  const phone = usePhone();
  const mode = phone ? 'list' : view;
  const listing = {
    mode,
    hrefFor,
    onOpen: open,
    onAction: fileAction,
    onSelfDestruct: selfDestructed,
    busy: working,
  } as const;
  const showEmpty =
    !loading &&
    !routeLoading &&
    !missingPath &&
    !locationError &&
    !error &&
    items.length === 0;

  const folderPage = (
    <>
      <PageBar
        crumbs={
          scope === 'files' && path
            ? [allFiles, ...folderTrail.slice(0, -1)]
            : undefined
        }
        title={title}
        actions={
          <>
            {scope === 'search' ? (
              <Button variant="ghost" size="sm" onClick={leaveSearch}>
                <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" />
                Back
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              aria-label="Refresh"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw size={16} strokeWidth={2} aria-hidden="true" />
            </Button>
            {scope === 'files' ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label="Filter files"
                aria-expanded={advanced}
                onClick={() => setAdvanced((value) => !value)}
              >
                <SlidersHorizontal
                  size={16}
                  strokeWidth={2}
                  aria-hidden="true"
                />
              </Button>
            ) : null}
            {scope !== 'bin' ? (
              <span className={styles.viewSwitch}>
                <SegmentedControl
                  label="Show files as"
                  size="xs"
                  value={view}
                  onValueChange={(value) =>
                    chooseView(value === 'grid' ? 'grid' : 'list')
                  }
                  options={[
                    { value: 'list', label: 'List' },
                    { value: 'grid', label: 'Grid' },
                  ]}
                />
              </span>
            ) : null}
            {scope === 'files' || scope === 'recent' ? (
              <DropdownMenuRoot>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" disabled={uploadBusy}>
                    <Plus size={16} strokeWidth={2} aria-hidden="true" />
                    Add
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    icon={<Upload size={16} strokeWidth={2} />}
                    onSelect={chooseFiles}
                  >
                    Upload Files
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    icon={<FolderPlus size={16} strokeWidth={2} />}
                    disabled={!canCreateFolder || working}
                    onSelect={() => edit('folder')}
                  >
                    New Folder
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    icon={<Hourglass size={16} strokeWidth={2} />}
                    disabled={!canUpload}
                    onSelect={() => {
                      setError('');
                      uploadTarget.current = path;
                      setSelfDestructUpload({
                        file: null,
                        duration: DEFAULT_DURATION,
                      });
                    }}
                  >
                    Self-Destructing File
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenuRoot>
            ) : null}
          </>
        }
      />
      <Page width={mode === 'grid' && scope !== 'bin' ? 'wide' : 'narrow'}>
        {scope === 'bin' ? (
          <Lead>
            A second chance: restore what you deleted within 45 days. Files that
            self-destruct never come here.
          </Lead>
        ) : scope === 'search' ? (
          <Lead>
            Files matching <strong>“{search}”</strong>, by name and by the words
            inside documents.
          </Lead>
        ) : scope === 'recent' ? (
          <Lead>The latest 20 changes across your workspace.</Lead>
        ) : !path ? (
          <Lead>
            Every space you can open in <strong>{session.org}</strong>. Drop
            files on a folder’s page to add them there.
          </Lead>
        ) : null}
        {advanced && scope === 'files' ? (
          <form
            className={styles.filter}
            onSubmit={(e) => {
              e.preventDefault();
              const value = new FormData(e.currentTarget).get('filter');
              setFilter(typeof value === 'string' ? value : '');
            }}
          >
            <Input
              name="filter"
              label="Filter"
              placeholder="is:pdf after:01-09-2026 sort:newest"
              description="Kinds, dates and order, such as is:pdf after:01-09-2026 sort:newest."
              defaultValue={filter}
            />
            <span className={styles.filterActions}>
              {filter ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setFilter('')}
                >
                  Clear
                </Button>
              ) : null}
              <Button type="submit" variant="secondary" size="sm">
                Apply
              </Button>
            </span>
          </form>
        ) : null}
        {locationError ? (
          <div className={styles.alert}>
            <Alert tone="danger" title="This link did not open">
              {locationError}
            </Alert>
          </div>
        ) : null}
        {missingPath ? (
          <div className={styles.alert}>
            <Alert tone="warning" title="File not found">
              Nothing is at <span className="mono">{missingPath}</span>, or it
              is not shared with you. Here is everything you can open instead.
            </Alert>
          </div>
        ) : null}
        {parent &&
        (parent.visibility === 'traversal' ||
          (parent.root_type === 'private' && parent.owner?.id !== actor)) ? (
          <div className={styles.alert}>
            <Alert tone="info" title="You may not see everything here">
              This folder shows only what is shared with you.
            </Alert>
          </div>
        ) : null}
        {error ? (
          <div className={styles.alert}>
            <Alert
              tone="danger"
              title="That did not work"
              onDismiss={() => setError('')}
            >
              {error}
            </Alert>
          </div>
        ) : null}
        {(loading || routeLoading) && !items.length ? (
          <div className={styles.loading}>
            <Skeleton label="Loading files" lines={5} avatar />
          </div>
        ) : null}
        {scope === 'files' ? (
          <>
            <FileList
              id="folders"
              title={path ? 'Folders' : 'Spaces'}
              entries={folders}
              scope="files"
              {...listing}
            />
            <FileList
              id="files"
              title="Files"
              entries={plainFiles}
              scope="files"
              {...listing}
            />
          </>
        ) : scope === 'recent' || scope === 'search' || scope === 'bin' ? (
          <FileList
            id="entries"
            title={
              scope === 'bin'
                ? 'Deleted'
                : scope === 'recent'
                  ? 'Latest'
                  : 'Results'
            }
            entries={items}
            scope={scope}
            {...listing}
          />
        ) : null}
        {showEmpty ? (
          <div className={styles.empty}>
            <EmptyState
              icon={<Folder size={20} strokeWidth={2} />}
              title={
                scope === 'search'
                  ? 'No matching files'
                  : scope === 'bin'
                    ? 'The bin is empty'
                    : 'Nothing here yet'
              }
              description={
                canUpload
                  ? 'Upload a file or make a folder. You can also drop files anywhere on this page.'
                  : scope === 'search'
                    ? 'Try another name, or a word inside a document.'
                    : scope === 'bin'
                      ? 'What you delete stays here for 45 days.'
                      : 'Only files and folders you can open appear here.'
              }
              action={
                canUpload ? (
                  <Button size="sm" onClick={chooseFiles}>
                    <Upload size={16} strokeWidth={2} aria-hidden="true" />
                    Upload Files
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : null}
        {items.length ? (
          <div className={styles.listFoot}>
            <span>
              {items.length} {items.length === 1 ? 'item' : 'items'}
            </span>
            {cursor ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void load(cursor)}
                disabled={loading}
              >
                Load More
              </Button>
            ) : null}
          </div>
        ) : null}
      </Page>
    </>
  );

  const page =
    scope === 'notifications' ? (
      <NotificationsPage
        org={session.org}
        state={inbox}
        onEntry={(entry) => {
          navigate(
            entry.type === 'folder'
              ? entry.path
              : entry.path.split('/').slice(0, -1).join('/'),
          );
          if (entry.type === 'file') {
            setSelected(entry);
            setTab('preview');
            history.replaceState(
              null,
              '',
              fileLocation(session.org, entry.path),
            );
          }
        }}
      />
    ) : scope === 'settings' ? (
      <SettingsPage
        session={session}
        uploadBusy={uploadBusy}
        onUnauthorized={onSignOut}
      />
    ) : selected && scope !== 'bin' ? (
      <FilePage
        key={selected.id}
        entry={selected}
        org={session.org}
        crumbs={[allFiles, ...trail(selected.path).slice(0, -1)]}
        tab={tab}
        onTab={setTab}
        reload={detailReload}
        onShare={(entry) => edit('share', entry)}
        onAction={fileAction}
        onChanged={entryChanged}
        notify={notify}
        onUnauthorized={onSignOut}
        onSelfDestructed={selfDestructed}
      />
    ) : (
      folderPage
    );

  const places = [...files, ...spaces, ...more].map((section) => ({
    key: section.key,
    label: section.label,
    icon: section.icon,
  }));

  return (
    <AppShell
      brandHref={addressOf('', 'files')}
      onBrand={() => navigate('')}
      search={
        <Button
          variant="soft"
          size="sm"
          className={styles.search}
          onClick={() => setSearchOpen(true)}
          aria-keyshortcuts="Meta+K Control+K"
          aria-label="Search files"
        >
          <Search size={16} strokeWidth={2.1} aria-hidden="true" />
          <span className={styles.searchLabel}>Search</span>
          <kbd data-sq="surface" className={styles.keys}>
            ⌘K
          </kbd>
        </Button>
      }
      account={
        <UserMenu
          className={styles.account}
          user={{
            name: actor.replace(/^[^:]+:/, ''),
            email: actor + ' · ' + session.org,
            plan: session.testing ? 'Testing' : undefined,
          }}
          showTheme={false}
          align="end"
          items={[
            {
              label: 'Switch Workspace',
              icon: <LayoutGrid size={16} strokeWidth={2} />,
              onSelect: () =>
                uploadBusy
                  ? toast({
                      type: 'warning',
                      title: 'An upload is in progress',
                      description:
                        'Finish or dismiss it before switching workspaces.',
                    })
                  : onChooseOrganization(),
            },
            {
              label: 'Settings',
              icon: <Settings size={16} strokeWidth={2} />,
              onSelect: () => navigate('', 'settings'),
            },
            {
              label: 'Help and Docs',
              icon: <BookOpen size={16} strokeWidth={2} />,
              onSelect: () =>
                window.open(
                  'https://docs.briefcase.teamofsilicons.com/',
                  '_blank',
                  'noopener',
                ),
            },
          ]}
          onSignOut={async () => {
            if (uploadBusy) {
              toast({
                type: 'warning',
                title: 'An upload is in progress',
                description: 'Finish or dismiss it before signing out.',
              });
              return;
            }
            try {
              await api('/session', 'DELETE');
              onSignOut();
            } catch (e) {
              fail(e);
            }
          }}
        />
      }
      sidebar={(close) => (
        <Sidebar
          org={session.org}
          active={active}
          files={files}
          spaces={spaces}
          more={more}
          unread={inbox.inbox.unread_count}
          switchLocked={uploadBusy ? 'Uploading' : undefined}
          onSwitch={() => {
            close();
            onChooseOrganization();
          }}
          onGo={(key) => {
            close();
            go(key);
          }}
          onNavigate={close}
        />
      )}
      mainProps={{
        'data-dragging': dragging ? '' : undefined,
        onDragEnter: (event) => {
          if (Array.from(event.dataTransfer.types).includes('Files')) {
            event.preventDefault();
            dragDepth.current++;
            setDragging(true);
          }
        },
        onDragOver: (event) => {
          if (Array.from(event.dataTransfer.types).includes('Files')) {
            event.preventDefault();
            event.dataTransfer.dropEffect = uploadBusy ? 'none' : 'copy';
          }
        },
        onDragLeave: (event) => {
          event.preventDefault();
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setDragging(false);
        },
        onDrop: (event) => {
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          if (!uploadBusy) beginUpload(Array.from(event.dataTransfer.files));
        },
      }}
    >
      {session.testing ? (
        <Banner
          title={
            'Testing environment · ' + (session.test_environment?.name ?? '')
          }
          action={
            <Button
              variant="secondary"
              size="sm"
              disabled={uploadBusy}
              onClick={returnToProduction}
            >
              Return to Production
            </Button>
          }
        >
          Files and changes stay here. Signed in as{' '}
          <span className="mono">{actor}</span>.
        </Banner>
      ) : null}
      {page}
      {dragging ? (
        <div className={styles.drop} aria-hidden="true">
          <span data-sq="surface" className={styles.dropCard}>
            <Upload size={24} strokeWidth={2} />
            <strong>
              {uploadBusy
                ? 'An upload is already in progress'
                : canUpload
                  ? 'Drop to upload here'
                  : 'Drop, then choose a folder'}
            </strong>
            <span>
              {canUpload
                ? path.split('/').join(' / ')
                : 'Where your files belong'}
            </span>
          </span>
        </div>
      ) : null}
      {uploadProgress !== null || retryUpload ? (
        <output data-sq="surface" className={styles.upload}>
          <span data-sq="surface" className={styles.uploadIcon}>
            {retryUpload ? (
              <Upload size={16} strokeWidth={2} aria-hidden="true" />
            ) : (
              <LoaderCircle
                className="spin"
                size={16}
                strokeWidth={2}
                aria-hidden="true"
              />
            )}
          </span>
          <span className={styles.uploadText}>
            <strong title={uploadName}>{uploadName}</strong>
            {retryUpload ? (
              <span className={styles.uploadError}>{uploadError}</span>
            ) : (
              <>
                <span>
                  {uploadProgress === 100
                    ? 'Finishing…'
                    : `Uploading · ${uploadProgress}%`}
                  {uploadCount > 1 ? ` · ${uploadCount - 1} waiting` : ''}
                </span>
                <span aria-hidden="true">
                  <Progress value={uploadProgress ?? 0} max={100} />
                </span>
              </>
            )}
            {retryUpload ? (
              <span className={styles.uploadActions}>
                {uploadRejected ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      uploadQueue.current = [];
                      uploadIntent.current = null;
                      uploadTarget.current = null;
                      setRetryUpload(false);
                      setUploadError('');
                      setUploadCount(0);
                    }}
                  >
                    Dismiss
                  </Button>
                ) : null}
                <Button size="sm" onClick={() => void upload()}>
                  Retry Upload
                </Button>
              </span>
            ) : null}
          </span>
        </output>
      ) : null}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const chosen = Array.from(event.target.files ?? []);
          beginUpload(chosen, uploadTarget.current ?? undefined);
          event.currentTarget.value = '';
        }}
      />
      <SearchDialog
        open={searchOpen}
        onOpenChange={setSearchOpen}
        initial={scope === 'search' ? search : ''}
        places={places}
        onSearch={searchFiles}
        onGo={(key) => go(key as SectionKey)}
      />
      {destination ? (
        <FolderPicker
          title={
            destination.move
              ? 'Move ' + destination.move.name
              : 'Where should these files go?'
          }
          description={
            destination.move
              ? 'Choose a folder you can add files to.'
              : 'Pick a home for your upload.'
          }
          excludePath={
            destination.move?.type === 'folder'
              ? destination.move.path
              : undefined
          }
          chooseLabel={destination.move ? 'Move Here' : 'Choose This Folder'}
          pendingLabel={destination.move ? 'Moving…' : 'Choosing…'}
          onClose={() => setDestination(null)}
          onChoose={(folder) => {
            const choice = destination;
            if (choice.move) {
              const entry = choice.move;
              const key = entry.id + ':' + folder.id;
              const operations = choice.moveOperations!;
              let operation = operations.get(key);
              if (!operation) {
                operation = crypto.randomUUID();
                operations.set(key, operation);
              }
              return api<Entry>('/entries/' + entry.id, 'PATCH', {
                parent_id: folder.id,
                operation_id: operation,
              })
                .then(async () => {
                  setDestination(null);
                  if (selected) leaveFile();
                  await refreshed(
                    'Moved ' + entry.name + ' to ' + folder.name + '.',
                  );
                })
                .catch((reason: unknown) => {
                  if (reason instanceof ApiError && reason.status === 401)
                    onSignOut();
                  throw reason;
                });
            }
            setDestination(null);
            if (choice.files.length) beginUpload(choice.files, folder.path);
            else {
              uploadTarget.current = folder.path;
              fileInput.current?.click();
            }
          }}
        />
      ) : null}
      <Dialog
        open={!!editor}
        onOpenChange={(value) => {
          if (!value && !working) setEditor(null);
        }}
      >
        {editor ? (
          <DialogContent
            className={dialogs.narrow}
            title={
              editor.kind === 'folder'
                ? 'New folder'
                : editor.kind === 'share'
                  ? 'Share ' + editor.entry?.name
                  : editor.kind === 'move'
                    ? 'Move ' + editor.entry?.name
                    : 'Rename ' + editor.entry?.name
            }
            description={
              editor.kind === 'share' ? (
                <>
                  Choose who can open <strong>{editor.entry?.name}</strong>, and
                  for how long.
                </>
              ) : editor.kind === 'folder' ? (
                editor.parent ? (
                  <>
                    Inside{' '}
                    <strong>{editor.parent.split('/').join(' / ')}</strong>.
                  </>
                ) : (
                  'A new space at the top level of your workspace.'
                )
              ) : editor.kind === 'move' ? (
                'Type the folder it moves to.'
              ) : (
                'A name that is easy to find.'
              )
            }
          >
            <form onSubmit={save}>
              <Fields>
                {editor.kind === 'folder' && editor.parent === '' ? (
                  <>
                    <Select
                      label="Kind of space"
                      value={editor.rootType}
                      disabled={working}
                      description={
                        editor.rootType === 'public'
                          ? 'Everyone in this organisation can read what is inside.'
                          : editor.rootType === 'tag'
                            ? 'Members of the team tag can read and add files.'
                            : 'Only you, until you share it.'
                      }
                      options={[
                        { value: 'private', label: 'Private' },
                        { value: 'public', label: 'Public' },
                        {
                          value: 'tag',
                          label: 'Team space',
                          disabled: !writableTags.length,
                        },
                      ]}
                      onValueChange={(value) => {
                        if (
                          value === 'public' ||
                          value === 'private' ||
                          value === 'tag'
                        )
                          setEditor((previous) =>
                            previous
                              ? {
                                  ...previous,
                                  rootType: value,
                                  tag:
                                    value === 'tag'
                                      ? writableTags[0]?.tag
                                      : undefined,
                                }
                              : null,
                          );
                      }}
                    />
                    {editor.rootType === 'tag' ? (
                      <Select
                        label="Team tag"
                        value={editor.tag}
                        placeholder="Choose a tag"
                        disabled={working}
                        options={writableTags.map((root) => ({
                          value: root.tag!,
                          label: root.tag!,
                        }))}
                        onValueChange={(value) =>
                          setEditor((previous) =>
                            previous ? { ...previous, tag: value } : null,
                          )
                        }
                      />
                    ) : null}
                  </>
                ) : null}
                {editor.kind === 'share' ? (
                  <Select
                    label="Share with"
                    value={recipientType}
                    disabled={working}
                    options={RECIPIENTS}
                    onValueChange={(value) => {
                      const next = RECIPIENTS.find(
                        (recipient) => recipient.value === value,
                      );
                      if (next) setRecipientType(next.value);
                    }}
                  />
                ) : null}
                <Input
                  label={
                    editor.kind === 'share'
                      ? (RECIPIENTS.find(
                          (recipient) => recipient.value === recipientType,
                        )?.label ?? 'Recipient')
                      : editor.kind === 'move'
                        ? 'Destination folder'
                        : 'Name'
                  }
                  disabled={working}
                  required
                  maxLength={255}
                  prefix={
                    editor.kind === 'share' &&
                    (recipientType === 'c' || recipientType === 'si')
                      ? recipientType + ':'
                      : undefined
                  }
                  placeholder={
                    editor.kind === 'share'
                      ? recipientType === 'email'
                        ? 'name@company.com'
                        : recipientType === 'tag'
                          ? 'design'
                          : 'id'
                      : undefined
                  }
                  value={editor.value}
                  onChange={(e) =>
                    setEditor((v) =>
                      v ? { ...v, value: e.target.value } : null,
                    )
                  }
                />
                {editor.kind === 'share' ? (
                  <div className={dialogs.group}>
                    <p className={dialogs.fieldLabel}>They can</p>
                    <div className={dialogs.rights}>
                      {(editor.entry?.type === 'folder'
                        ? ['read', 'write', 'update']
                        : ['read', 'update']
                      ).map((right) => (
                        <Checkbox
                          key={right}
                          label={
                            right === 'write'
                              ? 'Add files'
                              : right === 'read'
                                ? 'View and download'
                                : 'Edit content'
                          }
                          checked={
                            right === 'read' ||
                            (!editor.expiring && rights.includes(right))
                          }
                          disabled={
                            working || right === 'read' || !!editor.expiring
                          }
                          onCheckedChange={(checked) =>
                            setRights((v) =>
                              checked
                                ? [...v, right]
                                : v.filter((r) => r !== right),
                            )
                          }
                        />
                      ))}
                    </div>
                  </div>
                ) : null}
                {editor.kind === 'share' ? (
                  <div className={dialogs.group}>
                    <Checkbox
                      checked={!!editor.expiring}
                      disabled={working}
                      label="Ends after a while"
                      description={
                        editor.expiring
                          ? 'View and download only. Nobody is told when it ends, and other access they have stays.'
                          : 'Access stays until you remove it.'
                      }
                      onCheckedChange={(checked) =>
                        setEditor((v) =>
                          v
                            ? {
                                ...v,
                                expiring: checked
                                  ? DEFAULT_DURATION
                                  : undefined,
                              }
                            : null,
                        )
                      }
                    />
                    {editor.expiring ? (
                      <DurationPicker
                        id="share-expiring"
                        value={editor.expiring}
                        disabled={working}
                        onChange={(expiring) =>
                          setEditor((v) => (v ? { ...v, expiring } : null))
                        }
                      />
                    ) : null}
                  </div>
                ) : null}
                {dialogError ? <Note tone="danger">{dialogError}</Note> : null}
              </Fields>
              <DialogActions>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={working}
                  onClick={() => setEditor(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  loading={working}
                  disabled={
                    working ||
                    (editor.rootType === 'tag' && !editor.tag) ||
                    (!!editor.expiring &&
                      durationMinutes(editor.expiring) === null)
                  }
                >
                  {editor.kind === 'share'
                    ? editor.expiring
                      ? 'Share for ' +
                        (durationMinutes(editor.expiring)
                          ? spokenDuration(durationMinutes(editor.expiring)!)
                          : 'a While')
                      : 'Share'
                    : editor.kind === 'folder'
                      ? 'Create Folder'
                      : editor.kind === 'move'
                        ? 'Move Here'
                        : 'Save Name'}
                </Button>
              </DialogActions>
            </form>
          </DialogContent>
        ) : null}
      </Dialog>
      <Dialog
        open={!!selfDestructUpload}
        onOpenChange={(value) => {
          if (!value) setSelfDestructUpload(null);
        }}
      >
        {selfDestructUpload ? (
          <DialogContent
            className={dialogs.narrow}
            title="Upload a self-destructing file"
            description="Briefcase deletes it for good when its time runs out. It never goes to the bin."
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const minutes = durationMinutes(selfDestructUpload.duration);
                if (!selfDestructUpload.file || !minutes) return;
                setSelfDestructUpload(null);
                void upload(selfDestructUpload.file, minutes);
              }}
            >
              <Fields>
                <div className={dialogs.group}>
                  <p className={dialogs.fieldLabel}>File</p>
                  <span className={dialogs.fileChoice}>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        document.getElementById('self-destruct-file')?.click()
                      }
                    >
                      <Upload size={16} strokeWidth={2} aria-hidden="true" />
                      Choose File
                    </Button>
                    <span className={dialogs.fileName}>
                      {selfDestructUpload.file?.name ?? 'Nothing chosen yet'}
                    </span>
                  </span>
                  <input
                    id="self-destruct-file"
                    type="file"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0] ?? null;
                      setSelfDestructUpload((v) => (v ? { ...v, file } : null));
                    }}
                  />
                </div>
                <DurationPicker
                  id="self-destruct-duration"
                  label="Delete it after"
                  value={selfDestructUpload.duration}
                  onChange={(duration) =>
                    setSelfDestructUpload((v) =>
                      v ? { ...v, duration } : null,
                    )
                  }
                />
                <Note>
                  The timer starts when the upload finishes. Only new files can
                  self destruct; a later version keeps the same timer.
                </Note>
                {selfDestructClash ? (
                  <Note tone="danger">
                    A file named {selfDestructUpload.file?.name} is already
                    here. Rename yours, or upload it without self destruct.
                  </Note>
                ) : null}
              </Fields>
              <DialogActions>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setSelfDestructUpload(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={
                    !selfDestructUpload.file ||
                    durationMinutes(selfDestructUpload.duration) === null ||
                    selfDestructClash
                  }
                >
                  Upload
                </Button>
              </DialogActions>
            </form>
          </DialogContent>
        ) : null}
      </Dialog>
      <Dialog
        open={!!confirm}
        onOpenChange={(value) => {
          if (!value && !working) setConfirm(null);
        }}
      >
        {confirm ? (
          <DialogContent
            className={dialogs.narrow}
            title={
              confirm.self_destruct_at
                ? `Delete ${confirm.name} for good?`
                : `Move ${confirm.name} to the bin?`
            }
            description={
              confirm.self_destruct_at
                ? 'It is set to self destruct, so deleting it is permanent. It won’t go to the bin and can’t be recovered.'
                : 'It leaves your files and stays in the bin for 45 days. A folder’s contents go with it.'
            }
          >
            {dialogError ? <Note tone="danger">{dialogError}</Note> : null}
            <DialogActions>
              <Button
                variant="ghost"
                disabled={working}
                onClick={() => setConfirm(null)}
              >
                Keep It
              </Button>
              <Button
                variant="danger"
                loading={working}
                disabled={working}
                onClick={() => void remove()}
              >
                {confirm.self_destruct_at ? 'Delete for Good' : 'Move to Bin'}
              </Button>
            </DialogActions>
          </DialogContent>
        ) : null}
      </Dialog>
    </AppShell>
  );
}
