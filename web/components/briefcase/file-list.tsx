'use client';

/**
 * Files and folders, on the account site's rows (silicon-accounts components/account/parts/rows.tsx): an h2 with its
 * count over one boxed list, each row a tinted 28px tile, the name over one detail line in the soft grey, a menu of
 * actions beside it, and the whole row a link to the folder or file. The grid shows the same entries as the account
 * site's Home cards: a picture (an image file's own, else its kind) over the name and detail.
 */
import {
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  ArrowUpRight,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo2,
  Folder,
  FolderInput,
  History,
  MoreHorizontal,
  Pencil,
  Presentation,
  RotateCcw,
  Share2,
  Trash2,
} from 'lucide-react';
import { Badge } from '@teamofsilicons/silicon-ui/badge';
import { Button } from '@teamofsilicons/silicon-ui/button';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@teamofsilicons/silicon-ui/dropdown-menu';
import { browserUrl, bytes, date, type Entry } from '@/lib/api';
import { Row, RowLink, Section, Tile, follow } from '@/components/shell/page';
import { Lifetime } from './lifetime';
import styles from './file-list.module.css';

export type FileAction =
  | 'download'
  | 'rename'
  | 'move'
  | 'share'
  | 'delete'
  | 'restore'
  | 'details';

export type ListScope = 'files' | 'recent' | 'bin' | 'search';

type Kind = {
  icon: ComponentType<{ size?: number; strokeWidth?: number }>;
  label: string;
  tone: string;
};

const KINDS: Record<string, Kind> = {
  folder: { icon: Folder, label: 'Folder', tone: 'var(--file-folder)' },
  image: { icon: FileImage, label: 'Image', tone: 'var(--file-image)' },
  video: { icon: FileVideo2, label: 'Video', tone: 'var(--file-video)' },
  audio: { icon: FileAudio, label: 'Audio', tone: 'var(--file-audio)' },
  document: {
    icon: FileText,
    label: 'Document',
    tone: 'var(--file-document)',
  },
  spreadsheet: {
    icon: FileSpreadsheet,
    label: 'Spreadsheet',
    tone: 'var(--file-spreadsheet)',
  },
  presentation: {
    icon: Presentation,
    label: 'Presentation',
    tone: 'var(--file-presentation)',
  },
  archive: {
    icon: FileArchive,
    label: 'Archive',
    tone: 'var(--file-archive)',
  },
  code: { icon: FileCode2, label: 'Code', tone: 'var(--file-code)' },
  file: { icon: File, label: 'File', tone: 'var(--text-secondary)' },
};

// The API normally supplies its canonical render category. Older responses and
// imported metadata can omit it; use the same extension-first fallback as the
// backend's media classifier without fetching any file contents.
const EXTENSION_KINDS = Object.fromEntries(
  Object.entries({
    image:
      'apng avif bmp gif heic heif ico jfif jpeg jpg pjpeg png svg svgz tif tiff webp',
    video: '3g2 3gp avi flv m4v mkv mov mp4 mpeg mpg ogv webm wmv',
    document: 'doc docx epub md markdown odt pages pdf rst rtf tex txt',
    spreadsheet: 'csv numbers ods tsv xls xlsb xlsm xlsx',
    presentation: 'key odp pot potx ppt pptx',
    audio: 'aac aiff amr flac m4a mid midi mp3 oga ogg opus wav wma',
    archive: '7z br bz2 cab dmg gz gzip iso jar rar tar tgz txz xz zip zst',
    code: 'bat c cc cfg clj conf cpp cs css dart diff ejs elm env erl ex exs go gradle graphql h hbs hpp hs htm html ini ipynb java js json jsonl jsx kt kts less lock log lua m mjs ml patch php pl properties proto ps1 py r rb rs sass scala scss sh sql svelte swift tf toml ts tsx vue xml yaml yml zsh',
  }).flatMap(([kind, endings]) =>
    endings.split(' ').map((ending) => [ending, kind]),
  ),
);

const MIME_KINDS: [string, string[]][] = [
  ['image', ['image/']],
  ['video', ['video/']],
  ['audio', ['audio/']],
  [
    'document',
    [
      'text/plain',
      'text/markdown',
      'text/richtext',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessing',
      'application/vnd.oasis.opendocument.text',
    ],
  ],
  [
    'spreadsheet',
    [
      'text/csv',
      'text/tab-separated-values',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheet',
      'application/vnd.oasis.opendocument.spreadsheet',
    ],
  ],
  [
    'presentation',
    [
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentation',
      'application/vnd.oasis.opendocument.presentation',
    ],
  ],
  [
    'archive',
    [
      'application/zip',
      'application/gzip',
      'application/x-tar',
      'application/x-7z-compressed',
      'application/x-bzip2',
      'application/x-rar',
      'application/vnd.rar',
    ],
  ],
  [
    'code',
    [
      'text/',
      'application/json',
      'application/xml',
      'application/javascript',
      'application/sql',
      'application/yaml',
      'application/x-yaml',
    ],
  ],
];

function fileKind(entry: Pick<Entry, 'name' | 'render' | 'content_type'>) {
  const rendered = entry.render?.trim().toLowerCase() || '';
  if (
    rendered !== 'folder' &&
    rendered !== 'file' &&
    Object.hasOwn(KINDS, rendered)
  )
    return rendered;
  if (rendered === 'markdown') return 'document';
  const ending = entry.name.includes('.')
    ? entry.name.split('.').at(-1)?.toLowerCase()
    : '';
  if (ending && Object.hasOwn(EXTENSION_KINDS, ending))
    return EXTENSION_KINDS[ending];
  const mime = entry.content_type?.trim().toLowerCase() || '';
  return (
    MIME_KINDS.find(([, prefixes]) =>
      prefixes.some((prefix) => mime.startsWith(prefix)),
    )?.[0] || 'file'
  );
}

export function kindOf(
  entry: Pick<Entry, 'name' | 'render' | 'content_type'> & {
    type: 'file' | 'folder';
  },
): Kind {
  return entry.type === 'folder' ? KINDS.folder : KINDS[fileKind(entry)];
}

/** "PDF", or the kind's name when the name has no short extension. */
export function format(
  entry: Pick<Entry, 'name' | 'render' | 'content_type'> & {
    type: 'file' | 'folder';
  },
): string {
  if (entry.type === 'folder') return 'Folder';
  const ending = entry.name.includes('.') ? entry.name.split('.').at(-1) : '';
  return ending && /^[a-z0-9]{1,8}$/i.test(ending)
    ? ending.toUpperCase()
    : kindOf(entry).label;
}

/** Only small, readable image originals are used as pictures. */
function thumbnailUrl(entry: Entry): string | null {
  if (
    entry.type !== 'file' ||
    fileKind(entry) !== 'image' ||
    !entry.effective_access.includes('read') ||
    entry.deleted_at ||
    entry.size == null ||
    entry.size <= 0 ||
    entry.size > 5 * 1024 * 1024
  )
    return null;
  return browserUrl(
    '/browser/entries/' + encodeURIComponent(entry.id) + '/content',
  );
}

/** A row's lead: the entry's kind on a tinted 28px tile. */
export function FileTile({
  entry,
}: {
  entry: Pick<Entry, 'name' | 'render' | 'content_type'> & {
    type: 'file' | 'folder';
  };
}) {
  const { icon: Icon, tone } = kindOf(entry);
  return (
    <Tile tone={tone}>
      <Icon size={16} strokeWidth={2} />
    </Tile>
  );
}

function Picture({ entry }: { entry: Entry }) {
  const [failed, setFailed] = useState<string | null>(null);
  const source = thumbnailUrl(entry);
  const { icon: Icon, tone } = kindOf(entry);
  if (source && source !== failed)
    return (
      <span className={styles.picture} aria-hidden="true">
        {/* Authenticated originals must stay on the browser's cookie-bound origin. */}
        {/* eslint-disable-next-line next/no-img-element */}
        <img
          alt=""
          src={source}
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setFailed(source)}
        />
      </span>
    );
  return (
    <span
      className={styles.picture}
      data-kind=""
      style={{ '--kind': tone } as CSSProperties}
      aria-hidden="true"
    >
      <Icon size={40} strokeWidth={1.5} />
      {entry.type === 'file' ? (
        <span className={styles.format}>{format(entry)}</span>
      ) : null}
    </span>
  );
}

/** The actions an entry offers, in a menu behind a ⋯ button. */
export function EntryMenu({
  entry,
  inBin,
  onOpen,
  onAction,
  trigger = 'icon',
}: {
  entry: Entry;
  inBin: boolean;
  onOpen?: (entry: Entry) => void;
  onAction: (action: FileAction, entry: Entry) => void;
  trigger?: 'icon' | 'more';
}) {
  const canRead = entry.effective_access.includes('read');
  const canUpdate = entry.effective_access.includes('update');
  const canShare = entry.effective_access.includes('manage_permissions');
  const canDelete = entry.effective_access.includes('delete');
  const icon = (Icon: typeof Share2) => (
    <Icon size={16} strokeWidth={2} aria-hidden="true" />
  );
  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger asChild>
        <Button
          variant={trigger === 'more' ? 'secondary' : 'ghost'}
          size={trigger === 'more' ? 'sm' : 'xs'}
          aria-label={'Actions for ' + entry.name}
        >
          <MoreHorizontal size={16} strokeWidth={2} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {inBin ? (
          <DropdownMenuItem
            icon={icon(RotateCcw)}
            onSelect={() => onAction('restore', entry)}
          >
            Restore
          </DropdownMenuItem>
        ) : (
          <>
            {onOpen && (canRead || entry.type === 'folder') ? (
              <DropdownMenuItem
                icon={icon(ArrowUpRight)}
                onSelect={() => onOpen(entry)}
              >
                {entry.type === 'folder' ? 'Open' : 'Preview'}
              </DropdownMenuItem>
            ) : null}
            {canRead ? (
              <DropdownMenuItem
                icon={icon(Download)}
                onSelect={() => onAction('download', entry)}
              >
                Download
              </DropdownMenuItem>
            ) : null}
            {canShare ? (
              <DropdownMenuItem
                icon={icon(Share2)}
                onSelect={() => onAction('share', entry)}
              >
                Share
              </DropdownMenuItem>
            ) : null}
            {canUpdate ? (
              <>
                <DropdownMenuItem
                  icon={icon(Pencil)}
                  onSelect={() => onAction('rename', entry)}
                >
                  Rename
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon={icon(FolderInput)}
                  onSelect={() => onAction('move', entry)}
                >
                  Move
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuItem
              icon={icon(History)}
              onSelect={() => onAction('details', entry)}
            >
              Details and history
            </DropdownMenuItem>
            {canDelete ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  destructive
                  icon={icon(Trash2)}
                  onSelect={() => onAction('delete', entry)}
                >
                  {entry.self_destruct_at
                    ? 'Delete permanently'
                    : 'Move to bin'}
                </DropdownMenuItem>
              </>
            ) : null}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

/** Where an entry lives, without its own name: "Design / Autumn campaign". */
function folderOf(entry: Entry) {
  const parts = entry.path.split('/').slice(0, -1);
  return parts.length ? parts.join(' / ') : 'Top level';
}

function detail(entry: Entry, scope: ListScope): ReactNode {
  const parts: string[] = [];
  if (scope === 'bin') {
    parts.push('Deleted ' + date(entry.deleted_at));
    parts.push(folderOf(entry));
  } else {
    if (scope === 'recent' || scope === 'search') parts.push(folderOf(entry));
    parts.push(format(entry));
    if (entry.type === 'file') parts.push(bytes(entry.size));
    if (scope === 'files') parts.push(date(entry.updated_at));
  }
  return parts.join(' · ');
}

function Marks({
  entry,
  inBin,
  onSelfDestruct,
}: {
  entry: Entry;
  inBin: boolean;
  onSelfDestruct: (entry: Entry) => void;
}) {
  return (
    <>
      {entry.visibility === 'traversal' && !inBin ? (
        <Badge size="sm" tone="neutral">
          Shared contents only
        </Badge>
      ) : null}
      {entry.self_destruct_at && !inBin ? (
        <Lifetime
          key={entry.self_destruct_at}
          kind="self-destruct"
          at={entry.self_destruct_at}
          onElapsed={() => onSelfDestruct(entry)}
        />
      ) : null}
    </>
  );
}

export type FileListProps = {
  /** Section id prefix (unique on the page). */
  id: string;
  title: string;
  entries: Entry[];
  mode: 'list' | 'grid';
  scope: ListScope;
  hrefFor: (entry: Entry) => string;
  onOpen: (entry: Entry) => void;
  onAction: (action: FileAction, entry: Entry) => void;
  onSelfDestruct: (entry: Entry) => void;
  /** Disables the restore buttons while one runs. */
  busy?: boolean;
  description?: ReactNode;
};

/** One titled list (or grid) of entries. */
export function FileList({
  id,
  title,
  entries,
  mode,
  scope,
  hrefFor,
  onOpen,
  onAction,
  onSelfDestruct,
  busy,
  description,
}: FileListProps) {
  const inBin = scope === 'bin';
  if (!entries.length) return null;
  if (inBin)
    return (
      <Section
        id={id}
        title={title}
        count={entries.length}
        description={description}
      >
        {entries.map((entry) => (
          <Row
            key={entry.id}
            lead={<FileTile entry={entry} />}
            title={entry.name}
            detail={detail(entry, scope)}
          >
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => onAction('restore', entry)}
            >
              <RotateCcw size={14} strokeWidth={2} aria-hidden="true" /> Restore
            </Button>
          </Row>
        ))}
      </Section>
    );
  if (mode === 'grid')
    return (
      <Section
        id={id}
        title={title}
        count={entries.length}
        description={description}
        bare
      >
        <ul className={styles.grid}>
          {entries.map((entry) => (
            <li key={entry.id} className={styles.cardItem}>
              <a
                href={hrefFor(entry)}
                data-sq="surface"
                className={styles.card}
                onClick={follow(() => onOpen(entry))}
              >
                <Picture
                  key={entry.id + ':' + entry.updated_at}
                  entry={entry}
                />
                <span className={styles.cardText}>
                  <span className={styles.cardName} title={entry.name}>
                    {entry.name}
                  </span>
                  <span className={styles.cardDetail}>
                    {detail(entry, scope)}
                  </span>
                  {entry.self_destruct_at ||
                  entry.visibility === 'traversal' ? (
                    <span className={styles.cardMarks}>
                      <Marks
                        entry={entry}
                        inBin={inBin}
                        onSelfDestruct={onSelfDestruct}
                      />
                    </span>
                  ) : null}
                </span>
              </a>
              <span className={styles.cardMenu}>
                <EntryMenu
                  entry={entry}
                  inBin={inBin}
                  onOpen={onOpen}
                  onAction={onAction}
                />
              </span>
            </li>
          ))}
        </ul>
      </Section>
    );
  return (
    <Section
      id={id}
      title={title}
      count={entries.length}
      description={description}
    >
      {entries.map((entry) => (
        <RowLink
          key={entry.id}
          href={hrefFor(entry)}
          onOpen={() => onOpen(entry)}
          lead={<FileTile entry={entry} />}
          title={entry.name}
          detail={detail(entry, scope)}
          end={
            entry.self_destruct_at || entry.visibility === 'traversal' ? (
              <Marks
                entry={entry}
                inBin={inBin}
                onSelfDestruct={onSelfDestruct}
              />
            ) : undefined
          }
          chevron={false}
          menu={
            <EntryMenu
              entry={entry}
              inBin={inBin}
              onOpen={onOpen}
              onAction={onAction}
            />
          }
        />
      ))}
    </Section>
  );
}
