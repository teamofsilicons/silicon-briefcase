"use client";

/** Folders and files together, on My files, Shared, Recent and Bin: one open list, or a grid with folder tiles above file
 *  cards. Both share the three-dot menu (entry-actions.tsx). */
import Link from "next/link";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { Folder, LayoutGrid } from "kubai-icons-react/duotone";
import { SortableDataTable, type DataColumn, type SortState } from "@teamofsilicons/silicon-ui/sortable-data-table";
import { SkeletonBlock } from "@/components/foundation/feedback/skeleton-block";
import { useCurrentAccount } from "@/lib/client/accounts";
import { viewerAccess } from "@/lib/briefcase/file-identity";
import { date, size, type Account, type Entry, type SharedItem } from "@/lib/briefcase/types";
import { appIn, systemFolder } from "@/lib/briefcase/directory";
import { clearName, dayGroup, nameParts, saidDate } from "@/lib/briefcase/file-names";
import { AppLogo, useApps, useEntryName, usePlaces } from "./apps";
import { AddedBy, sourceOf, useAdders, type Adder } from "./added-by";
import { EntryMenu, type RunAction } from "./entry-actions";
import { FileIcon } from "./file-kind";
import { canShow, Thumbnail } from "./thumbnail";
import { usePeople } from "./people-query";
import styles from "./directory-view.module.css";

export type FileMode = "files" | "shared" | "recent" | "bin";

type DirectoryProps = {
  entries: Entry[];
  /** Which page this is, which decides what is said about each file. */
  mode?: FileMode;
  /** On Shared: who shared each entry, whose Briefcase it is in, and when. */
  shares?: Map<string, SharedItem>;
  /** What the top level is called, for a file that is in no folder. */
  place?: string;
  /** On Recent: the address of the folder a file is in. */
  placeHref?: (entry: Entry) => string;
  /** The file whose details are open beside the list. */
  current?: string;
  layout: "list" | "grid";
  /** Names the list for screen readers. */
  label: string;
  onAction: RunAction;
};

const shortDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

/** Folders and files lead with the same 28px (40px on a card), so their names line up. In the list they are `quiet`: 20px,
 *  with no photos beside them. */
export function Mark({ entry, large, quiet }: { entry: Entry; large?: boolean; quiet?: boolean }) {
  const system = systemFolder(entry);
  const app = useApps([system === "app" ? appIn(entry.path) : null]);
  if (system === "app") return <AppLogo app={app(entry.name)} size={large ? "large" : quiet ? "small" : undefined} />;
  if (entry.type !== "folder") return <FileIcon entry={entry} size={large ? "large" : quiet ? "quiet" : undefined} />;
  const look = { size: large ? 36 : quiet ? 20 : 24, trigger: "auto" as const };
  // Grey, and not a folder: Briefcase's own, not one you made.
  return (
    <span className={quiet ? styles.mark : styles.folderIcon} data-large={large ? "" : undefined} aria-hidden="true">
      {system ? <LayoutGrid {...look} color="var(--text-secondary)" /> : <Folder {...look} color="var(--file-folder)" />}
    </span>
  );
}

/** What a file is called here: without the code an app put before it, which the tooltip and the details still have. */
const shownName = (entry: Entry, name: string) => entry.type === "file" ? clearName(name) : name;

/** A file's type at the end of its name, in a span of its own so that it can look different. */
function Ending({ entry, text }: { entry: Entry; text: string }) {
  const at = entry.type === "file" ? text.search(/\.[a-z0-9]{1,5}$/i) : -1;
  return at < 1 ? text : <>{text.slice(0, at)}<span className={styles.ending}>{text.slice(at)}</span></>;
}

/** One line that gives way in the middle, so the end of a long name and its type always show. */
function Name({ entry, name }: { entry: Entry; name: string }) {
  const shown = shownName(entry, name);
  const [start, end] = nameParts(shown);
  if (!end) return <span className={styles.name} data-type={entry.type} title={name}><Ending entry={entry} text={shown} /></span>;
  return (
    <span className={styles.longName} data-type={entry.type} title={name}>
      <span className="sr-only">{shown}</span>
      <span className={styles.name} aria-hidden="true">{start}</span><span className={styles.nameEnd} aria-hidden="true"><Ending entry={entry} text={end} /></span>
    </span>
  );
}

function EntryName({ entry, note }: { entry: Entry; note?: string }) {
  const name = useEntryName(entry);
  return (
    <span className={styles.text}>
      <Name entry={entry} name={name} />
      {entry.self_destruct_at ? <span className={styles.deadline}>Deletes {date(entry.self_destruct_at)}</span> : null}
      {note ? <span className={styles.note} title={note}>{note}</span> : null}
    </span>
  );
}

/** Whether the window is at least this wide. Drawn wide on the server, then set right before the first paint. */
export function useWide(width: number) {
  const query = `(min-width: ${width}px)`;
  return useSyncExternalStore(
    changed => { const media = window.matchMedia(query); media.addEventListener("change", changed); return () => media.removeEventListener("change", changed); },
    () => window.matchMedia(query).matches, () => true);
}

/** The names and photos people have here: a saved contact's first, then the ones on the share. */
function useSharers(shares: DirectoryProps["shares"]) {
  const people = usePeople(!!shares);
  return (entry: Entry) => {
    const share = shares?.get(entry.id);
    if (!share) return null;
    const known = ({ uuid, ...account }: Account): Adder => {
      const person = people.data?.items.find(item => item.uuid === uuid);
      return { name: person?.display_name?.trim() || account.display_name?.trim() || account.id || "Unknown account", photo: person?.pfp_url ?? person?.fallback_pfp_url ?? account.pfp_url };
    };
    const senders = share.shared_by ?? [];
    return {
      owner: known(share.owner), senders: senders.map(known), at: share.shared_at,
      own: senders.some(person => person.uuid === share.owner.uuid), where: `${share.owner.id ?? known(share.owner).name}’s Briefcase`,
    };
  };
}

/** The same in one line, where there are no columns: on a card, and on a phone. */
function shareWords(share: ReturnType<ReturnType<typeof useSharers>>) {
  if (!share) return undefined;
  return [share.senders.length ? `Shared by ${share.senders.map(person => person.name).join(", ")}` : "", share.own ? "" : `Owner ${share.owner.name}`].filter(Boolean).join(" · ");
}

/** Apps comes first in a drive, however its files are sorted. */
const first = (entry: Entry) => systemFolder(entry) === "apps";
const pinned = (entries: Entry[]) => [...entries.filter(first), ...entries.filter(entry => !first(entry))];

type FileRow = { entry: Entry; name: string; from: string | null; owner: string | null; access: string | null; location: string; adder: string | null; created: number | null; modified: number | null; shared: number | null; deleted: number | null; size: number | null };

const time = (value: string | null | undefined) => value ? Date.parse(value) : null;
const day = (value: unknown, now: Date) => typeof value === "number"
  ? <time className={styles.detail} dateTime={new Date(value).toISOString()} title={date(new Date(value).toISOString())}>{saidDate(new Date(value).toISOString(), now)}</time> : null;
const words = (value: unknown) => typeof value === "string" ? <span className={`${styles.name} ${styles.detail}`} title={value}>{value}</span> : null;

/** `own` is what a row says; beside it is what it sorts by, which differs only for Apps. */
type SortedRow = FileRow & { own: FileRow };

type ColumnKey = Exclude<keyof FileRow, "entry"> | "actions";
/** The columns of each page after the name, and in what order they go when there is less room. A phone has room for a line
 *  under the name; on Shared that says who, in words. What is dropped is still in the details. */
const PAGES: Record<Exclude<FileMode, "recent">, { columns: ColumnKey[]; drop: ColumnKey[]; phone: ColumnKey[] }> = {
  files: { columns: ["adder", "modified", "size"], drop: ["adder", "size", "modified"], phone: ["modified", "size"] },
  shared: { columns: ["from", "owner", "access", "shared"], drop: ["access", "shared", "owner", "from"], phone: [] },
  bin: { columns: ["location", "deleted", "size"], drop: ["size", "location", "deleted"], phone: ["deleted", "size"] },
};
/** The least room the names get before a column goes. */
const NAME_ROOM = 232;

/** The width a list has, which also changes when the details open beside it. Known before the first paint. */
function useRoom(box: RefObject<HTMLElement | null>) {
  const subscribe = (changed: () => void) => {
    const observer = new ResizeObserver(changed);
    if (box.current) observer.observe(box.current);
    return () => observer.disconnect();
  };
  return useSyncExternalStore(subscribe, () => box.current?.clientWidth ?? Infinity, () => Infinity);
}

function FileList({ entries, label, onAction, mode = "files", shares, place = "My files", current }: Omit<DirectoryProps, "layout" | "mode" | "placeHref"> & { mode?: Exclude<FileMode, "recent"> }) {
  const [now] = useState(() => new Date());
  const box = useRef<HTMLDivElement>(null);
  const room = useRoom(box);
  const phone = !useWide(621);
  const adderOf = useAdders(entries);
  const shareOf = useSharers(shares);
  const named = usePlaces(entries.map(entry => entry.path));
  // The service dates a change to a folder by its own name, place and link, never by what was put in it, and gives it no
  // size. So only files show a date here; Recent lists that very change, so there a folder does too.
  const said = entries.map((entry): FileRow => {
    const share = shareOf(entry);
    return {
      entry, name: systemFolder(entry) ? named(entry.path).at(-1) ?? entry.name : shownName(entry, entry.name), adder: adderOf(entry)?.name ?? null, created: time(entry.created_at),
      from: share?.senders[0]?.name ?? null, owner: share?.owner.name ?? null, access: share ? viewerAccess(entry) : null, shared: time(share?.at),
      location: named(entry.path).slice(0, -1).join(" / ") || place, deleted: time(entry.deleted_at),
      modified: entry.type === "file" ? time(entry.updated_at) : null, size: entry.type === "file" ? entry.size : null,
    };
  });
  const all: Record<ColumnKey, DataColumn<SortedRow>> = {
    name: { key: "name", label: "Name", sortable: true, width: "auto", render: (_, { entry }) => (
      <button type="button" className={styles.open} data-entry={entry.id} aria-current={entry.id === current || undefined} onClick={() => onAction("open", entry)}><Mark entry={entry} quiet /><EntryName entry={entry} note={phone ? shareWords(shareOf(entry)) : undefined} /></button>
    ) },
    from: { key: "from", label: "Shared by", sortable: true, width: 176, render: (_, { entry }) => {
      const senders = shareOf(entry)?.senders ?? [];
      return senders[0] ? <AddedBy plain adder={senders[0]} others={senders.slice(1).map(person => person.name)} /> : null;
    } },
    owner: { key: "owner", label: "Owner", sortable: true, width: 160, render: (_, { entry }) => { const share = shareOf(entry); return share ? <AddedBy plain adder={share.owner} /> : null; } },
    access: { key: "access", label: "Your access", sortable: true, width: 192, render: (_, { own }) => words(own.access) },
    location: { key: "location", label: "Location", sortable: true, width: 192, render: (_, { own }) => words(own.location) },
    adder: { key: "adder", label: "Added by", sortable: true, width: 176, render: (_, { entry }) => { const adder = adderOf(entry); return adder ? <AddedBy plain adder={adder} /> : null; } },
    created: { key: "created", label: "Created", sortable: true, numeric: false, width: 136, render: (_, { own }) => day(own.created, now) },
    modified: { key: "modified", label: "Modified", sortable: true, numeric: false, width: 136, render: (_, { own }) => day(own.modified, now) },
    shared: { key: "shared", label: "Shared", sortable: true, numeric: false, width: 136, render: (_, { own }) => day(own.shared, now) },
    deleted: { key: "deleted", label: "Deleted", sortable: true, numeric: false, width: 136, render: (_, { own }) => day(own.deleted, now) },
    size: { key: "size", label: "Size", sortable: true, numeric: true, width: 104, render: (_, { own }) => own.size == null ? null : <span className={styles.detail}>{size(own.size)}</span> },
    actions: { key: "actions", label: "Actions", sortable: false, width: 48, render: (_, { entry }) => <EntryMenu entry={entry} onAction={onAction} className={styles.actions} where={shareOf(entry)?.where} /> },
  };
  const page = PAGES[mode];
  // A column with nothing in it is not shown. People's names arrive later, so theirs does not wait for them.
  // One that would say the same in every row is not either: who added them, or an owner who is also who shared it.
  const mixed = new Set(entries.filter(entry => entry.owner !== undefined && !systemFolder(entry)).map(sourceOf)).size > 1;
  let keys = (phone ? page.phone : page.columns).filter(key => key === "adder" ? mixed : key === "owner" ? entries.some(entry => !shareOf(entry)?.own) : said.some(row => row[key as keyof FileRow] != null));
  const taken = () => ["actions" as const, ...keys].reduce((sum, key) => sum + Number(all[key].width), NAME_ROOM);
  if (!phone) for (const key of page.drop) if (taken() > room) keys = keys.filter(kept => kept !== key);
  const filled = [all.name, ...keys.map(key => all[key]), all.actions];
  // The table only flips between up and down. A third choice of a heading starts it again in the usual order, folders first.
  const sorted = useRef<SortState | null>(null);
  const cleared = useRef<string | null>(null);
  const [round, setRound] = useState(0);
  const [down, setDown] = useState(false);
  const rows = said.map((row): SortedRow => {
    if (mode !== "files" || !first(row.entry)) return { ...row, own: row };
    // The lowest and highest text and numbers there are, so that it is first both ways.
    const [text, number] = down ? ["\uFFFF", Infinity] : ["\uFFFE", -Infinity];
    return { entry: row.entry, own: row, name: text, from: text, owner: text, access: text, location: text, adder: text, created: number, modified: number, shared: number, deleted: number, size: number };
  });
  function sort(next: SortState) {
    const last = sorted.current;
    setDown(next.direction === "desc");
    if (last?.key !== next.key || last.direction !== "desc") { sorted.current = next; return; }
    cleared.current = next.key;
    setDown(false);
    setRound(count => count + 1);
  }
  useLayoutEffect(() => {
    // A new table starts unsorted. Focus stays on the heading that was chosen.
    sorted.current = null;
    if (cleared.current) box.current?.querySelector<HTMLElement>(`th[data-key="${cleared.current}"] button`)?.focus({ preventScroll: true });
    cleared.current = null;
  }, [round]);
  return <div ref={box} className={styles.list}><SortableDataTable key={round} rows={rows} columns={filled} rowKey={row => row.entry.id} caption={label} onSortChange={sort} /></div>;
}

/** Today, Yesterday and so on, each with its entries in the order they came. */
function byDay(entries: Entry[], now: Date) {
  const days = new Map<string, Entry[]>();
  for (const entry of entries) {
    const heading = entry.updated_at ? dayGroup(entry.updated_at, now) : "Older";
    days.set(heading, [...days.get(heading) ?? [], entry]);
  }
  return days;
}

/** Recent, told by day. The days are the only headings to look at: a name, a folder and a time explain themselves. The
 *  order is the news, so it does not sort. */
function DayList({ entries, label, onAction, place = "My files", placeHref, current }: Omit<DirectoryProps, "layout" | "mode" | "shares">) {
  const [now] = useState(() => new Date());
  const phone = !useWide(621);
  const named = usePlaces(entries.map(entry => entry.path));
  const where = (entry: Entry) => named(entry.path).slice(0, -1).join(" / ") || place;
  return (
    <div className={styles.list}>
      <table className={styles.days}>
        <caption className="sr-only">{label}</caption>
        <colgroup><col />{phone ? null : <col className={styles.placeCell} />}<col className={styles.timeCell} /><col className={styles.menuCell} /></colgroup>
        <thead className="sr-only"><tr><th scope="col">Name</th>{phone ? null : <th scope="col">Location</th>}<th scope="col">Modified</th><th scope="col">Actions</th></tr></thead>
        {[...byDay(entries, now)].map(([heading, items]) => (
          <tbody key={heading}>
            <tr className={styles.dayHeading}><th scope="rowgroup" colSpan={phone ? 3 : 4}>{heading}</th></tr>
            {items.map(entry => (
              <tr key={entry.id} className={styles.dayRow}>
                <td><button type="button" className={styles.open} data-entry={entry.id} aria-current={entry.id === current || undefined} onClick={() => onAction("open", entry)}><Mark entry={entry} quiet /><EntryName entry={entry} note={phone ? where(entry) : undefined} /></button></td>
                {phone ? null : <td className={styles.placeCell}>{placeHref ? <Link href={placeHref(entry)} className={`${styles.name} ${styles.detail} ${styles.place}`} title={`Open ${where(entry)}`}>{where(entry)}</Link> : words(where(entry))}</td>}
                <td className={styles.timeCell}>{entry.updated_at ? <time className={styles.detail} dateTime={entry.updated_at} title={date(entry.updated_at)}>{saidDate(entry.updated_at, now, true)}</time> : null}</td>
                <td className={styles.menuCell}><EntryMenu entry={entry} onAction={onAction} className={styles.actions} /></td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/** Folders are one-line tiles: there is nothing in them to show. Files are cards that show the file, under its name;
 *  where none of them can, they are small cards with an icon. Off My files, both also say in words
 *  what the page is about: who shared it, when it changed and where it is, or when it was deleted. */
export function Cards({ entries, label, onAction, tiles, mode = "files", shares, current, place = "My files", page = entries }: Omit<DirectoryProps, "layout"> & { tiles?: boolean; page?: Entry[] }) {
  const [now] = useState(() => new Date());
  const named = usePlaces(entries.map(entry => entry.path));
  const shareOf = useSharers(shares);
  const you = useCurrentAccount()?.uuid;
  // One look for all the cards on a page, whichever day they are under.
  const pictures = !tiles && page.some(entry => canShow(entry, you));
  const about = (entry: Entry) => {
    const share = shareOf(entry);
    if (share) return shareWords(share);
    if (mode === "recent") return [entry.updated_at ? saidDate(entry.updated_at, now, true) : "", named(entry.path).slice(0, -1).join(" / ") || place].filter(Boolean).join(" · ");
    return mode === "bin" && entry.deleted_at ? `Deleted ${shortDate.format(new Date(entry.deleted_at))}` : undefined;
  };
  return (
    <ul className={tiles ? styles.tiles : styles.cards} data-pictures={pictures ? "" : undefined} aria-label={label}>
      {entries.map(entry => (
        <li key={entry.id} data-sq="surface" className={styles.card}>
          <button type="button" className={tiles ? styles.tileOpen : styles.cardOpen} data-entry={entry.id} aria-current={entry.id === current || undefined} onClick={() => onAction("open", entry)}>{pictures ? null : <Mark entry={entry} large={!tiles} />}<EntryName entry={entry} note={about(entry)} />{pictures ? <Thumbnail entry={entry} you={you} /> : null}</button>
          <EntryMenu entry={entry} onAction={onAction} className={styles.actions} where={shareOf(entry)?.where} />
        </li>
      ))}
    </ul>
  );
}

export function DirectoryView({ entries: given, layout, label, place, placeHref, ...rest }: DirectoryProps) {
  const entries = rest.mode === "files" || !rest.mode ? pinned(given) : given;
  if (layout === "list") {
    const { mode, ...list } = rest;
    return mode === "recent" ? <DayList entries={entries} label={label} place={place} placeHref={placeHref} current={rest.current} onAction={rest.onAction} /> : <FileList entries={entries} label={label} place={place} mode={mode} {...list} />;
  }
  return rest.mode === "recent" ? <DayGrid entries={entries} label={label} place={place} {...rest} /> : <Grid entries={entries} label={label} place={place} {...rest} />;
}

/** Recent's cards, under the same days as its list. */
function DayGrid({ entries, label, ...rest }: Omit<DirectoryProps, "layout">) {
  const [now] = useState(() => new Date());
  return (
    <div className={styles.dayGrid}>
      {[...byDay(entries, now)].map(([heading, items]) => (
        <section key={heading} aria-label={heading}>
          <h2 className={styles.gridHeading}>{heading}</h2>
          <Grid entries={items} page={entries} label={`${label}, ${heading}`} {...rest} />
        </section>
      ))}
    </div>
  );
}

/** The shape of the grid while its files load. */
export function GridSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      <ul className={styles.tiles} aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <li key={index} data-sq="surface" className={styles.card}>
            <span className={styles.tileOpen}><SkeletonBlock width="28px" height="28px" index={index} /><SkeletonBlock width={`${[44, 32, 52, 38, 28, 46][index]}%`} height="0.875rem" index={index} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Grid({ entries, label, ...rest }: Omit<DirectoryProps, "layout"> & { page?: Entry[] }) {
  // Each keeps the order it came in: by name in a folder, the service's everywhere else.
  const folders = entries.filter(entry => entry.type === "folder");
  const files = entries.filter(entry => entry.type !== "folder");
  return (
    <div className={styles.grid}>
      {folders.length > 0 ? <Cards tiles entries={folders} label={`${label}: folders`} {...rest} /> : null}
      {files.length > 0 ? <Cards entries={files} label={files.length === entries.length ? label : `${label}: files`} {...rest} /> : null}
    </div>
  );
}
