"use client";

/** My files, Shared, Recent and Bin: the same title, tools and list. A directory shows its immediate folders and files.
 * Keep filtered views, shares, Recent and Bin in the order supplied by the service. */
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, FolderUp, Info, LayoutGrid, List, LoaderCircle, Upload, X } from "lucide-react";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Button } from "@teamofsilicons/silicon-ui/button";
import type { FilterChip } from "@teamofsilicons/silicon-ui/filter-toolbar";
import { Input } from "@teamofsilicons/silicon-ui/input";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { Dialog, DialogContent } from "@teamofsilicons/silicon-ui/dialog";
import { Page } from "@/components/foundation/layout/layout";
import { useNarrow } from "@/components/foundation/layout/side-panel";
import { PageBar, type Crumb } from "@/components/foundation/page/page-bar";
import { Row, Section, SectionSkeleton, Tile } from "@/components/foundation/page/rows";
import { Start } from "@/components/foundation/page/start";
import { LoadFailed, LoadNote } from "@/components/foundation/feedback/load-failed";
import { isWorkAccount, useCurrentAccount } from "@/lib/client/accounts";
import { api } from "@/lib/client/api";
import { LARGE_FILE, uploadFile, useDirectTransfers } from "@/lib/client/upload";
import type { ApiErrorInit } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { creationParent, directoryGroups, driveContext, folderHref, resolveDrive, systemFolder } from "@/lib/briefcase/directory";
import { WaitingShares } from "@/components/briefcase/share-review";
import { sharedPeople, type FilePerson } from "@/lib/briefcase/file-identity";
import { fileFields, fileFilterQuery } from "@/lib/briefcase/file-filters";
import { message, size, type Entry, type SharedItem } from "@/lib/briefcase/types";
import { PeopleFilter } from "./people-filter";
import { usePeople } from "./people-query";
import { useOrganizations } from "./organizations-query";
import { drivesQuery } from "./drives-query";
import { filesQuery, folderQuery, openFiles, useLoadAhead } from "./files-query";
import { usePlaces } from "./apps";
import { useFileView } from "./file-view";
import { forgetOpened, keepOpened } from "@/lib/client/opened-files";
import { DirectoryView, GridSkeleton, type FileMode } from "./directory-view";
import { useEntryActions } from "./entry-actions";
import { EntryDetail } from "./entry-detail";
import { refreshEntry } from "./entry-queries";
import type { FileContext } from "./file-facts";
import { FilterMenu, Filters, TrustFilter } from "./file-filters";
import { Lightbox } from "./lightbox";
import { ShareDialog } from "./share-dialog";
import binArt from "./art/bin.webp";
import clockArt from "./art/clock.webp";
import folderArt from "./art/folder.webp";
import searchArt from "./art/search.webp";
import sharedArt from "./art/shared.webp";
import styles from "./files.module.css";

type FileItem = { entry: Entry; people?: FilePerson[]; share?: SharedItem };
type Selection = { entry: Entry; opener?: HTMLElement | null };
/** The file in the lightbox, and the files on the page in the order they are shown, to go through with the arrows. */
type Viewing = Selection & { files: Entry[] };
type Transfer = { id: string; file: File; status: "waiting" | "uploading" | "done" | "failed"; sent?: number; error?: string; abort: AbortController; parent: string; minutes: string };

/** Small files sent at once, which hides the wait between them. A big file goes alone: its parts already fill the line, and sent as one request it could miss the time limit. */
const CONCURRENT_UPLOADS = 3;
const uploadSlots = (item: Transfer) => item.file.size > LARGE_FILE ? CONCURRENT_UPLOADS : 1;

function uploadStatus(item: Transfer) {
  if (item.status === "waiting") return "Waiting…";
  if (item.status === "done") return "Uploaded";
  if (item.status === "failed") return "Failed";
  if (item.sent === undefined) return "Preparing…";
  // The whole file has left; the service is still storing it.
  return item.sent >= 1 ? "Saving…" : `Uploading… ${Math.floor(item.sent * 100)}%`;
}

/** Icons only; the names are there for screen readers and as tooltips. */
export const VIEWS = [
  { value: "grid", label: "Grid", accessory: <span title="Grid"><LayoutGrid size={16} strokeWidth={2} aria-hidden="true" /></span> },
  { value: "list", label: "List", accessory: <span title="List"><List size={16} strokeWidth={2} aria-hidden="true" /></span> },
];

const focused = () => document.activeElement instanceof HTMLElement ? document.activeElement : null;

export function FileBrowser({ mode = "files", accountUuid, initialEntry: found, entryError, sharedFrom = "", sharedContacts = "", sharedTrust = "" }: { mode?: FileMode; accountUuid: string; initialEntry?: Entry; entryError?: ApiErrorInit | null; sharedFrom?: string; sharedContacts?: string; sharedTrust?: string }) {
  // The address says which folder is open. Opening one changes only the address, not the page (`openFiles`).
  const params = useSearchParams();
  const drive = params.get("drive") ?? "", folder = params.get("path") ?? "", action = params.get("action");
  // A linked file belongs to the address that named it.
  const initialEntry = params.has("entry") ? found : undefined;
  const router = useRouter();
  const account = useCurrentAccount();
  const organizations = useOrganizations();
  const work = organizations.data?.organizations[0];
  // Personal or work is known from the account itself on the first render, so the title never changes as data arrives.
  const workAccount = !!work || isWorkAccount(account);
  const cache = useQueryClient();
  const [filters, setFilters] = useState<FilterChip[]>([]);
  const filter = fileFilterQuery(filters);
  const [from, setFrom] = useState(sharedFrom);
  const [contactFilter, setContactFilter] = useState(sharedContacts);
  const [minTrust, setMinTrust] = useState(sharedTrust);
  const people = usePeople(mode === "shared");
  const linkedFile = initialEntry?.type === "file" && !initialEntry.deleted_at;
  const [selected, setSelected] = useState<Selection | null>(initialEntry && !linkedFile ? { entry: initialEntry } : null);
  const [viewing, setViewing] = useState<Viewing | null>(initialEntry && linkedFile ? { entry: initialEntry, files: [] } : null);
  const [sharing, setSharing] = useState<Selection | null>(null);
  const narrow = useNarrow();
  // The details stay open beside the files, so close them when the folder or drive changes.
  const location = JSON.stringify([drive, folder]);
  // A search result or permanent address names a file to open (?entry=), possibly while this page is already showing.
  const linked = initialEntry?.id;
  const [shown, setShown] = useState({ location, linked });
  if (shown.location !== location || shown.linked !== linked) {
    setShown({ location, linked });
    if (initialEntry && shown.linked !== linked) {
      setSelected(linkedFile ? null : { entry: initialEntry });
      setViewing(linkedFile ? { entry: initialEntry, files: [] } : null);
    } else if (shown.location !== location) { setSelected(null); setViewing(null); }
  }
  const [newFolder, setNewFolder] = useState(false);
  const [uploadDialog, setUploadDialog] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [dragging, setDragging] = useState(false);
  const direct = useDirectTransfers();
  const uploads = useRef<{ waiting: Transfer[]; running: number }>({ waiting: [], running: 0 });
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [uploadMinutes, setUploadMinutes] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const actionHandled = useRef<string | undefined>(undefined);
  // The workspace's layout has already seeded these.
  const drives = useQuery(drivesQuery(accountUuid));
  const { active: activeDrive, section } = resolveDrive(drives.data?.items, drive, accountUuid, account?.id);
  const owner = { uuid: accountUuid, id: account?.id };
  const currentFolder = useQuery({ ...folderQuery(owner, drive, folder), enabled: !!folder });
  // Each page and each folder keeps its own view. A folder opened from the list above it is known by that list at once.
  const listedFolder = () => cache.getQueryData(filesQuery({ mode, account: owner, drive, folder: folder.split("/").slice(0, -1).join("/") }).queryKey)
    ?.pages.flatMap(page => page.items as Entry[]).find(item => item.type === "folder" && item.path === folder)?.id;
  const [view, setLayout] = useFileView(mode === "files" && folder ? currentFolder.data?.id ?? listedFolder() : `${mode}:${activeDrive?.owner.uuid ?? (drive || accountUuid)}`, location);
  const layout = view ?? "grid";
  const pages = useInfiniteQuery(filesQuery({ mode, account: owner, drive, folder, filter, from, contacts: contactFilter, trust: minTrust }));
  const loadAhead = useLoadAhead();
  // Listing attribution stays separate from the entry cache, which refreshes from /entries/{id}.
  const entries = useMemo(() => pages.data?.pages.flatMap(page => page.items.map((item): FileItem =>
    "entry" in item
      ? { entry: item.entry, people: sharedPeople(item), share: item }
      : { entry: item },
  )) ?? [], [pages.data]);
  // What is opened here, the search offers first. Nothing in the bin, which only comes back by restoring it.
  const openFile = viewing?.entry, openFolder = mode === "files" ? currentFolder.data : undefined;
  useEffect(() => { if (openFile && !openFile.deleted_at) keepOpened(accountUuid, openFile); }, [accountUuid, openFile]);
  useEffect(() => { if (openFolder && !systemFolder(openFolder)) keepOpened(accountUuid, openFolder); }, [accountUuid, openFolder]);
  const lost = entryError?.status === 404 ? params.get("entry") : null;
  useEffect(() => { if (lost) forgetOpened(accountUuid, lost); }, [accountUuid, lost]);
  const shares = useMemo(() => mode === "shared" ? new Map(entries.flatMap(({ entry, share }) => share ? [[entry.id, share] as const] : [])) : undefined, [entries, mode]);
  const directory = mode === "files" && !filter;
  // A folder's own contents: folders, then files, by name. Filtered results keep the service's order.
  const listed = useMemo(() => {
    const items = entries.map(item => item.entry);
    if (!directory) return items;
    const { folders, files } = directoryGroups(items);
    return [...folders, ...files];
  }, [directory, entries]);
  const parent = currentFolder.isError || drives.isError ? undefined : creationParent(activeDrive, folder, currentFolder.data);
  const canCreate = mode === "files" && section !== null && !!parent;
  const cannotCreate = !canCreate && drives.isSuccess && (!folder || currentFolder.isSuccess);
  useEffect(() => {
    if (!action) {
      actionHandled.current = undefined;
      return;
    }
    // Wait until the folder's access is known, then open the dialog or say why it cannot open.
    if (!(canCreate || cannotCreate) || actionHandled.current === action) return;
    actionHandled.current = action;
    if (cannotCreate) notify.info("You can’t add files here", "Ask the owner to let you add files.");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address asks for the dialog once, after the folder's access has loaded
    else if (action === "new-folder") setNewFolder(true);
    else if (action === "upload") setUploadDialog(true);
    const url = new URL(window.location.href);
    url.searchParams.delete("action");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, [action, canCreate, cannotCreate]);
  const foreign = section === "/shared";
  const context = section === null
    ? { title: "Files", label: "Drive", account: drive }
    : driveContext(activeDrive, foreign, workAccount, work?.name);
  const driveName = context.title;
  const parts = folder.split("/").filter(Boolean);
  const labels = usePlaces([folder])(folder);
  const accountLabel = context.account || (!foreign && account?.id);
  const destination = [accountLabel || context.label, labels.join(" / ") || driveName].join(" / ");
  const title = mode === "shared" ? "Shared with me" : mode === "recent" ? "Recent" : mode === "bin" ? "Bin" : labels.at(-1) || driveName;
  const description = mode === "bin" ? "Deleted files stay here for 45 days."
    : mode === "recent" ? activeDrive?.relation === "custodial" ? `What changed lately in ${driveName}.` : "What changed lately in your files." : "";
  // Contact filters need Silicon Contacts, so they show once it answers.
  const contactsKnown = people.data?.contacts_status === "connected";
  const filtered = !!(filter || from || contactFilter || minTrust);
  const locationError = mode === "files" ? currentFolder.error ?? drives.error : null;
  const resolvingLocation = directory && (drives.isPending || (!!folder && currentFolder.isPending));
  const loading = pages.isPending || (!view && !currentFolder.isError) || (!entries.length && resolvingLocation && !pages.error && !locationError);
  const empty = pages.isSuccess && !entries.length && !locationError && !resolvingLocation;
  const noMatches = empty && filtered;
  // One cause often fails everything here, so it is said once: in place of the files, or in a line above those already here.
  const problem = (pages.isFetchNextPageError ? null : pages.error) ?? locationError;
  const failed = !entries.length && !loading ? problem : null;
  const stale = failed ? null : problem;
  const own = activeDrive ? activeDrive.relation === "own" : !drive;
  const missing = mode === "shared" ? "what’s shared with you" : folder && mode === "files" ? "this folder" : !own ? "these files" : mode === "bin" ? "your bin" : mode === "recent" ? "your recent files" : "your files";
  const again = () => Promise.all([pages.error ? pages.refetch() : null, currentFolder.error ? currentFolder.refetch() : null, drives.error ? drives.refetch() : null]);

  function clearFilters() {
    setFilters([]);
    setFrom("");
    setContactFilter("");
    setMinTrust("");
  }

  function navigate(path: string, selectedDrive = drive) {
    // Folder navigation returns to a directory listing, even from drive-wide results.
    setFilters([]);
    const params = new URLSearchParams(); if (path) params.set("path", path); if (selectedDrive) params.set("drive", selectedDrive);
    openFiles(router, `/files${params.size ? `?${params}` : ""}`);
  }
  // The folders above this one, then the drive: the page bar's way back (the folder itself is the title).
  // In a Silicon's Briefcase the other pages lead with whose it is, which a phone shows nowhere else.
  const trail: Crumb[] = mode !== "files" && activeDrive?.relation === "custodial" ? [{ label: driveName, onClick: () => navigate("") }] : mode === "files" && parts.length ? [{ label: driveName, onClick: () => foreign ? router.push("/shared") : navigate("") }, ...parts.slice(0, -1).map((part, index) => ({ label: labels[index] ?? part, onClick: () => navigate(parts.slice(0, index + 1).join("/")) }))] : [];
  /** Once the linked file is no longer the one showing, the address stops naming it, so its link can open it again. */
  function dropLink() {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("entry")) return;
    url.searchParams.delete("entry");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }
  /** A folder opens. A file opens in the lightbox, or in the details while they are open, to compare one with the next. */
  function open(entry: Entry, opener = focused()) {
    if (entry.type === "folder" && mode !== "bin") navigate(entry.path, entry.org_id);
    else if (mode === "bin" || (selected && selected.entry.id !== entry.id)) showDetails(entry, opener);
    else {
      // The list and the grid each have their own order, so take it from the page.
      const files = [...document.querySelectorAll<HTMLElement>("#main [data-entry]")].flatMap(({ dataset }) => listed.find(item => item.id === dataset.entry && item.type === "file") ?? []);
      setViewing({ entry, files, opener }); dropLink();
    }
  }
  /** A folder someone is about to open starts loading. */
  function restOn(target: EventTarget) {
    const id = target instanceof Element ? target.closest("li, tr")?.querySelector<HTMLElement>("[data-entry]")?.dataset.entry : undefined;
    const entry = mode === "bin" ? undefined : listed.find(item => item.id === id && item.type === "folder");
    loadAhead(entry && { mode: "files", drive: entry.org_id, folder: entry.path });
  }
  function showDetails(entry: Entry, opener = focused()) { setSelected({ entry, opener }); dropLink(); }
  // A file opened from its link is there before the page's files are.
  const around = viewing?.files.length ? viewing.files : listed.filter(item => item.type === "file");
  const index = viewing ? around.findIndex(item => item.id === viewing.entry.id) : -1;
  function step(by: number) {
    const next = around[index + by];
    if (index < 0 || !viewing || !next) return;
    setViewing({ ...viewing, entry: next, files: around }); dropLink();
  }
  function closeViewer() {
    // The details beside the files go on with the file that was looked at last.
    if (viewing && selected && selected.entry.id !== viewing.entry.id) setSelected({ entry: viewing.entry });
    setViewing(null); dropLink();
  }
  function contextOf(entry: Entry): FileContext {
    const item = entries.find(item => item.entry.id === entry.id);
    if (mode === "shared") return { owner: item?.share?.owner, people: item?.people, place: "Shared with me" };
    const owner = drives.data?.items.find(({ owner }) => owner.uuid === entry.org_id)?.owner;
    return { owner, place: driveName, href: mode === "bin" ? undefined : folderHref({ ...entry, org_id: activeDrive?.owner.uuid ?? entry.org_id }, drives.data?.items) };
  }
  function changed(entry: Entry, gone: boolean) {
    if (gone) {
      forgetOpened(accountUuid, entry.id);
      setSelected(current => current?.entry.id === entry.id ? null : current);
      setViewing(current => current?.entry.id === entry.id ? null : current);
    }
    void refreshEntry(cache, entry.id);
  }
  const actions = useEntryActions({
    changed,
    show: (entry, view, opener) => {
      if (view === "open") open(entry, opener ?? undefined);
      else if (view === "details") showDetails(entry, opener ?? undefined);
      else setSharing({ entry, opener });
    },
  });
  // The delete timer belongs to one upload. Later uploads and dropped files are kept unless it is set again.
  function closeUpload() { setUploadDialog(false); setUploadMinutes(""); }
  async function createFolder(event: FormEvent) {
    event.preventDefault();
    if (!canCreate || !parent || !folderName.trim()) return;
    setBusy(true); setFailure("");
    try {
      await api.post("/v1/entries", { name: folderName.trim(), parent_id: parent, invitees: [] }, { idempotencyKey: true });
      setNewFolder(false); setFolderName(""); await cache.invalidateQueries({ queryKey: ["files"] }); notify.success("Folder created");
    } catch (error) { setFailure(message(error)); } finally { setBusy(false); }
  }
  function change(id: string, next: Partial<Transfer>) { setTransfers(previous => previous.map(t => t.id === id ? { ...t, ...next } : t)); }
  async function transfer(item: Transfer) {
    change(item.id, { status: "uploading" });
    let percent = -1;
    // Redraws the page once per percent, not on each of the browser's many events.
    const onUploadProgress = (sent: number) => { if (Math.floor(sent * 100) !== percent) { percent = Math.floor(sent * 100); change(item.id, { sent }); } };
    try {
      await uploadFile(item.file, {
        parent_id: item.parent,
        ...(item.minutes ? { self_destruct_minutes: Number(item.minutes) } : {}),
      }, { direct, signal: item.abort.signal, idempotencyKey: item.id, onUploadProgress });
      change(item.id, { status: "done" });
      void cache.invalidateQueries({ queryKey: ["files"] });
    } catch (error) { change(item.id, { status: "failed", error: message(error) }); }
  }
  /** Sends files a few at a time, across every drop and retry; each keeps its idempotency key. */
  function enqueue(items: Transfer[]) {
    const queue = uploads.current;
    queue.waiting.push(...items);
    const next = () => {
      queue.waiting = queue.waiting.filter(item => !item.abort.signal.aborted);
      while (queue.waiting.length && queue.running + uploadSlots(queue.waiting[0]!) <= CONCURRENT_UPLOADS) {
        const item = queue.waiting.shift()!, slots = uploadSlots(item);
        queue.running += slots;
        void transfer(item).finally(() => { queue.running -= slots; next(); });
      }
    };
    next();
  }
  function retry(item: Transfer) {
    const again: Transfer = { ...item, status: "waiting", sent: undefined, error: undefined, abort: new AbortController() };
    change(item.id, again); enqueue([again]);
  }
  function dismiss(item: Transfer) { item.abort.abort(); setTransfers(previous => previous.filter(t => t.id !== item.id)); }
  function upload(files: FileList | File[]) {
    if (!canCreate || !parent) return;
    const added = Array.from(files).map(file => ({ id: crypto.randomUUID(), file, status: "waiting" as const, abort: new AbortController(), parent, minutes: uploadMinutes }));
    setTransfers(previous => [...previous, ...added]);
    enqueue(added);
  }

  return <div className={styles.shellLayout} data-details={selected ? "" : undefined}>
    <div className={styles.mainColumn}>
      <PageBar trail={trail} title={title} actions={
      <div className={styles.barActions}>
        {folder && currentFolder.data && mode === "files" ? <Button variant="ghost" size="sm" onClick={() => showDetails(currentFolder.data)} aria-label="Folder details and sharing"><Info size={16} strokeWidth={2} aria-hidden="true" />Details</Button> : null}
      </div>
    } />
      <Page width="default" className={styles.page}>
      {entryError && !problem && params.has("entry") ? <LoadNote error={entryError} what="the file from your link" /> : null}
      <input ref={fileInput} type="file" multiple hidden onChange={event => { if (event.target.files) upload(event.target.files); event.target.value = ""; closeUpload(); }} />
      {mode === "shared" && !failed ? <WaitingShares drive={accountUuid} quiet={!!stale} /> : null}
      {/* Nothing to narrow or arrange, unless the filters are why it failed. */}
      {failed && !filtered ? null : <div className={styles.toolbar}>
        {mode === "files" ? (
          <Filters label="Drive filters" active={filters.length > 0} onClear={() => setFilters([])}>
            {fileFields.map(field => (
              <FilterMenu key={field.id} label={field.label} any={`Any ${field.label.toLowerCase()}`} options={field.options.map(option => ({ value: option.label, label: option.label }))}
                value={filters.find(chip => chip.id === field.id)?.value ?? ""}
                onChange={value => setFilters(current => [...current.filter(chip => chip.id !== field.id), ...(value ? [{ id: field.id, label: field.label, value }] : [])])} />
            ))}
          </Filters>
        ) : mode === "shared" ? (
          <Filters label="People filters" active={filtered} onClear={clearFilters}>
            <PeopleFilter label="Shared by" people={people.data?.items ?? []} loading={people.isPending} value={from} onChange={setFrom} />
            {contactsKnown || contactFilter ? <FilterMenu label="Contacts" any="Everyone" value={contactFilter} disabled={!contactsKnown} options={[{ value: "saved", label: "Saved" }, { value: "unsaved", label: "Not saved" }]}
              onChange={value => { setContactFilter(value); if (value === "unsaved") setMinTrust(""); }} /> : null}
            {contactsKnown || minTrust ? <TrustFilter value={minTrust} disabled={!contactsKnown} onChange={value => { setMinTrust(value); if (value) setContactFilter("saved"); }} /> : null}
          </Filters>
        ) : <p className={styles.lead}>{description}</p>}
        <SegmentedControl size="xs" label="View" value={layout} onValueChange={value => setLayout(value === "grid" ? "grid" : "list")}
          className={styles.view} options={VIEWS} />
      </div>}
      {mode === "shared" && !failed && people.data?.contacts_status === "disconnected" ? <p className={styles.hint}><Link href="/contacts">Connect Silicon Contacts</Link> to find files by who you know.</p> : null}
      {mode === "shared" && !problem && (people.error || people.data?.contacts_status === "unavailable") ? <LoadNote error={people.error ?? { status: 503, message: "" }} what="your contacts" retry={people.refetch} /> : null}
      {mode === "files" && filter ? <p className={styles.hint}>Showing matches from every folder. Clear the filters to go back to {labels.at(-1) || driveName}.</p> : null}
      {directory && folder === "apps" && !failed ? <p className={styles.hint}>Files {foreign || activeDrive?.relation === "custodial" ? "connected apps keep here" : "your connected apps keep for you"}.</p> : null}
      {directory && currentFolder.data?.visibility === "traversal" ? <Alert tone="info" title="Shared items only">You only see what’s shared with you in this folder.</Alert> : null}
      {transfers.length > 0 ? <Section id="uploads" title="Uploads" count={transfers.length}>
        <span className="sr-only" aria-live="polite">{transfers.filter(item => item.status === "done").length} of {transfers.length} uploaded</span>
        {transfers.map(item => (
          <Row key={item.id} lead={<Tile>{item.status === "done" ? <Check size={16} strokeWidth={2} /> : item.status === "failed" ? <X size={16} strokeWidth={2} /> : <LoaderCircle className="spin" size={16} strokeWidth={2} />}</Tile>} title={item.file.name} detail={<>{size(item.file.size)} · <span>{uploadStatus(item)}</span></>} error={item.error}>
            {item.status === "failed" ? <Button size="sm" variant="secondary" onClick={() => retry(item)}>Retry</Button> : null}
            {item.status === "uploading"
              ? <Button size="sm" variant="ghost" aria-label={`Cancel ${item.file.name}`} onClick={() => item.abort.abort()}><X size={16} strokeWidth={2} aria-hidden="true" /></Button>
              : <Button size="sm" variant="ghost" aria-label={`${item.status === "waiting" ? "Cancel" : "Dismiss"} ${item.file.name}`} onClick={() => dismiss(item)}><X size={16} strokeWidth={2} aria-hidden="true" /></Button>}
          </Row>
        ))}
      </Section> : null}
      {stale ? <LoadNote error={stale} what="the latest files" retry={again} /> : null}
      {failed ? <LoadFailed error={failed} what={missing} safe={mode !== "bin"} retry={again} /> : <div className={styles.dropArea} data-dragging={dragging ? "" : undefined} onPointerOver={event => restOn(event.target)} onPointerLeave={() => loadAhead()} onFocus={event => restOn(event.target)} onDragOver={event => { event.preventDefault(); if (canCreate) setDragging(true); }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); upload(event.dataTransfer.files); }}>
        {dragging && canCreate ? <div className={styles.dropHint} role="status"><FolderUp size={26} aria-hidden="true" />Drop files in {destination}</div> : null}
        {loading ? (
          layout === "grid" ? <GridSkeleton label="Loading your files" /> : <SectionSkeleton rows={6} label="Loading your files" />
        ) : empty ? (
          <div className={styles.empty} data-directory={directory || undefined} data-sq="surface">
            {noMatches ? (
              <Start as="empty" image={searchArt} title="No matching files" description={mode === "shared" ? "Try other filters." : "Try other filters."}>
                <Button variant="secondary" size="sm" onClick={clearFilters}>Clear Filters</Button>
              </Start>
            ) : directory ? (
              <Start as="empty" image={folderArt} title={folder ? "This folder is empty" : "No files yet"}
                description={canCreate ? "Drop files here, or choose them." : "Ask the owner to let you add files."}>
                {canCreate ? <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()}>Choose Files</Button> : null}
              </Start>
            ) : mode === "shared" ? (
              <Start as="empty" image={sharedArt} title="Nothing shared yet" description="When someone shares files with you, you’ll see them here." />
            ) : mode === "bin" ? (
              <Start as="empty" image={binArt} title="Nothing in the bin" description="You can bring back deleted files from here." />
            ) : (
              <Start as="empty" image={clockArt} title="No recent changes" description="Files you add or change will show up here." />
            )}
          </div>
        ) : !entries.length ? null : (
          <DirectoryView key={JSON.stringify([drive, folder, filter])} current={selected?.entry.id} entries={listed} mode={mode} shares={shares} place={driveName} placeHref={entry => folderHref({ ...entry, org_id: activeDrive?.owner.uuid ?? entry.org_id }, drives.data?.items)}
            layout={layout} label={mode !== "files" ? title : directory ? "Files in this folder" : "Matching files"} onAction={actions.run} />
        )}
      </div>}
      {pages.isFetchNextPageError && pages.error ? (
        <LoadNote error={pages.error} what="more files" retry={pages.fetchNextPage} />
      ) : (!directory && entries.length > 0) || pages.hasNextPage ? <div className={styles.listFoot}>
        <span>{entries.length} {entries.length === 1 ? "item" : "items"}{pages.hasNextPage ? " loaded" : ""}{pages.hasNextPage && layout === "list" && mode !== "recent" ? ". Only these are sorted." : ""}</span>
        {pages.hasNextPage ? <Button variant="secondary" size="sm" loading={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>Load More</Button> : null}
      </div> : null}
      </Page>
    </div>
    {actions.dialog}
    <Dialog open={newFolder} onOpenChange={setNewFolder}>
      <DialogContent title="New Folder" description={`Create in ${destination}`}>
        <form onSubmit={createFolder} className={styles.form}>
          <Input label="Folder name" value={folderName} onChange={event => setFolderName(event.target.value)} required autoFocus />
          {failure ? <Alert tone="danger" title="Couldn’t make this folder">{failure}</Alert> : null}
          <div className={styles.dialogActions}>
            <Button type="button" variant="ghost" onClick={() => setNewFolder(false)}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!canCreate || !folderName.trim()}>Create Folder</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
    <Dialog open={uploadDialog} onOpenChange={open => { if (!open) closeUpload(); }}>
      <DialogContent title="Upload files" description={`Add files to ${destination}`}>
        <div className={styles.form}>
          <Input
            label="Delete automatically after (optional)"
            description="In minutes. Leave it empty to keep the files."
            type="number"
            min={1}
            max={43200}
            placeholder="Keep permanently"
            value={uploadMinutes}
            onChange={event => setUploadMinutes(event.target.value)}
          />
          <div className={styles.dialogActions}>
            <Button variant="ghost" onClick={closeUpload}>Cancel</Button>
            <Button onClick={() => fileInput.current?.click()}><Upload size={16} strokeWidth={2} aria-hidden="true" />Choose files</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
    {/* Under 1024px the details cover the page, so they wait while a file is looked at or shared. */}
    {selected && !(narrow && (viewing || sharing)) ? (
      <EntryDetail key={selected.entry.id} entry={selected.entry} context={contextOf(selected.entry)} narrow={narrow} here={selected.entry.id === currentFolder.data?.id} opener={selected.opener}
        onAction={actions.run} onClose={() => { setSelected(null); dropLink(); }} />
    ) : null}
    {viewing ? (
      <Lightbox entry={viewing.entry} context={contextOf(viewing.entry)} index={index} count={index < 0 ? 1 : around.length} more={pages.hasNextPage} opener={viewing.opener}
        step={step} onAction={actions.run} onChanged={changed} onClose={closeViewer} />
    ) : null}
    {sharing ? <ShareDialog key={`share-${sharing.entry.id}`} entry={sharing.entry} opener={sharing.opener} onClose={() => setSharing(null)} /> : null}
  </div>;
}
