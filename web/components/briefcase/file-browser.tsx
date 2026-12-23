"use client";

/** A directory shows its immediate folders and files. Keep search, filtered views,
 * shares, Recent and Bin in the order supplied by the service. */
import Link from "next/link";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { Check, FolderPlus, FolderUp, HardDrive, Info, LoaderCircle, Timer, Upload, X } from "lucide-react";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { FilterToolbar, type FilterChip } from "@teamofsilicons/silicon-ui/filter-toolbar";
import { Input } from "@teamofsilicons/silicon-ui/input";
import { SearchField } from "@teamofsilicons/silicon-ui/search-field";
import { Select } from "@teamofsilicons/silicon-ui/select";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { Dialog, DialogContent } from "@teamofsilicons/silicon-ui/dialog";
import { EmptyState } from "@teamofsilicons/silicon-ui/empty-state";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar, type Crumb } from "@/components/foundation/page/page-bar";
import { ActionItem, Row, Section, SectionSkeleton, Tile } from "@/components/foundation/page/rows";
import { ErrorAlert } from "@/components/foundation/feedback/error-alert";
import { isWorkAccount, useCurrentAccount } from "@/lib/client/accounts";
import { api } from "@/lib/client/api";
import { notify } from "@/lib/notify";
import { creationParent, driveContext, resolveDrive } from "@/lib/briefcase/directory";
import { sharedPeople, type FilePerson } from "@/lib/briefcase/file-identity";
import { fileFields, fileFilterQuery } from "@/lib/briefcase/file-filters";
import { date, message, size, type Drive, type Entry, type EntryPage, type SharedPage } from "@/lib/briefcase/types";
import { usePeople } from "./people-query";
import { SharedFileInfo } from "./shared-file-info";
import { useOrganizations } from "./organizations-query";
import { drivesQuery } from "./drives-query";
import { DirectoryView } from "./directory-view";
import { EntryDetail } from "./entry-detail";
import { FileTile, kindOf } from "./file-kind";
import styles from "./files.module.css";

type Mode = "files" | "shared" | "recent" | "bin";
type FileItem = { entry: Entry; people?: FilePerson[]; driveLabel?: string };
type Selection = { entry: Entry; tab: "preview" | "details" };
type Transfer = { id: string; file: File; status: "uploading" | "done" | "failed"; error?: string; abort: AbortController; parent: string; minutes: string };

/** One line under an entry's name: what it is, and what matters about it here. */
function detailFor(entry: Entry, mode: Mode) {
  if (entry.self_destruct_at) return `Deletes ${date(entry.self_destruct_at)}`;
  if (mode === "bin") return `Deleted ${date(entry.deleted_at)} · ${entry.path}`;
  if (mode !== "files") return entry.path;
  const what = entry.type === "folder" ? "Folder" : `${kindOf(entry).label} · ${size(entry.size)}`;
  return entry.origin_app_id ? `${what} · Created by ${entry.origin_app_id}` : what;
}

export function FileBrowser({ mode = "files", accountUuid, drive = "", folder = "", initialDrives, initialEntry, sharedFrom = "", sharedContacts = "", sharedTrust = "" }: { mode?: Mode; accountUuid: string; drive?: string; folder?: string; initialDrives?: { items: Drive[] }; initialEntry?: Entry; sharedFrom?: string; sharedContacts?: string; sharedTrust?: string }) {
  const router = useRouter();
  const account = useCurrentAccount();
  const organizations = useOrganizations();
  const work = organizations.data?.organizations[0];
  // Personal or work is known from the account itself on the first render, so the title never changes as data arrives.
  const workAccount = !!work || isWorkAccount(account);
  const [uploadOptions, setUploadOptions] = useState(false);
  const cache = useQueryClient();
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<FilterChip[]>([]);
  const filter = fileFilterQuery(filters);
  const [from, setFrom] = useState(sharedFrom);
  const [contactFilter, setContactFilter] = useState(sharedContacts);
  const [minTrust, setMinTrust] = useState(sharedTrust);
  const people = usePeople(mode === "shared");
  const [selected, setSelected] = useState<Selection | null>(initialEntry ? { entry: initialEntry, tab: "preview" } : null);
  const [newFolder, setNewFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [dragging, setDragging] = useState(false);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [uploadMinutes, setUploadMinutes] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const drives = useQuery({ ...drivesQuery(accountUuid), initialData: initialDrives });
  const { active: activeDrive, section } = resolveDrive(drives.data?.items, drive, accountUuid, account?.id);
  const currentFolder = useQuery({ queryKey: ["folder", accountUuid, drive, folder], queryFn: () => api.get<Entry>(`/v1/paths/${encodeURIComponent(drive || accountUuid)}/${folder.split("/").map(encodeURIComponent).join("/")}`), enabled: !!folder });
  const pages = useInfiniteQuery({
    queryKey: ["files", mode, accountUuid, drive, folder, query, filter, from, contactFilter, minTrust], initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<EntryPage | SharedPage> => {
      if (query && mode !== "shared") {
        const result = await api.get<{ items: { entry: Entry }[] }>("/v1/search", { query: { q: query, limit: 20 }, signal });
        return { items: result.items.map(item => item.entry), next_cursor: null };
      }
      if (mode === "shared") {
        if (minTrust && (!Number.isInteger(Number(minTrust)) || Number(minTrust) < 1 || Number(minTrust) > 255)) throw new Error("Minimum trust must be a whole number from 1 to 255.");
        return api.get<SharedPage>("/v1/shared", { query: { cursor: pageParam, from: from || undefined, contacts: contactFilter || undefined, min_trust: minTrust || undefined, q: query || undefined }, signal });
      }
      return api.get<EntryPage>(mode === "bin" ? "/v1/bin" : "/v1/entries", {
        query: { drive, cursor: pageParam, ...(mode !== "bin" ? { path: mode === "files" && !filter ? folder : undefined, filter: mode === "recent" ? "last:100" : filter } : {}) }, signal,
      });
    }, getNextPageParam: last => last.next_cursor ?? undefined,
  });
  // Listing attribution stays separate from the entry cache, which refreshes from /entries/{id}.
  const entries = useMemo(() => pages.data?.pages.flatMap(page => page.items.map((item): FileItem =>
    "entry" in item
      ? { entry: item.entry, people: sharedPeople(item), driveLabel: item.owner.id ?? item.owner.uuid }
      : { entry: item },
  )) ?? [], [pages.data]);
  const selectedPeople = selected ? entries.find(({ entry }) => entry.id === selected.entry.id)?.people : undefined;
  const directory = mode === "files" && !query && !filter;
  const directoryEntries = useMemo(() => directory ? entries.map(item => item.entry) : [], [directory, entries]);
  const parent = currentFolder.isError || drives.isError ? undefined : creationParent(activeDrive, folder, currentFolder.data);
  const canCreate = mode === "files" && section !== null && !!parent;
  const foreign = section === "/shared";
  const context = section === null
    ? { title: "Files", label: "Drive", account: drive }
    : driveContext(activeDrive, foreign, workAccount, work?.name);
  const driveName = context.title;
  const accountLabel = context.account || (!foreign && account?.id);
  const destination = [accountLabel || context.label, folder || driveName].join(" / ");
  const parts = folder.split("/").filter(Boolean);
  const title = mode === "shared" ? "Shared with me" : query ? "Search results" : mode === "recent" ? "Recent" : mode === "bin" ? "Bin" : parts.at(-1) || driveName;
  const description = mode === "bin" ? "Deleted files stay here for 45 days. Self-destructing files are removed permanently."
    : mode === "shared" ? "Files shared directly with you, your teams, and your organization."
    : mode === "recent" ? "The latest changes across your drive." : "";
  const filtered = !!(query || filter || from || contactFilter || minTrust);
  const locationError = mode === "files" && (currentFolder.error || drives.error);
  const resolvingLocation = directory && (drives.isPending || (!!folder && currentFolder.isPending));
  const loading = pages.isPending || (!entries.length && resolvingLocation && !pages.error && !locationError);
  const empty = pages.isSuccess && !entries.length && !locationError && !resolvingLocation;
  const noMatches = empty && filtered;

  function clearSearch() {
    setQuery("");
    setSearch("");
    searchInput.current?.focus();
  }

  function clearFilters() {
    setFilters([]);
    setFrom("");
    setContactFilter("");
    setMinTrust("");
    searchInput.current?.focus();
  }

  function navigate(path: string, selectedDrive = drive) {
    // Folder navigation returns to a directory listing, even from drive-wide results.
    setQuery("");
    setSearch("");
    setFilters([]);
    const params = new URLSearchParams(); if (path) params.set("path", path); if (selectedDrive) params.set("drive", selectedDrive);
    router.push(`/files${params.size ? `?${params}` : ""}`);
  }
  // The folders above this one, then the drive: the page bar's way back (the folder itself is the title).
  const trail: Crumb[] = mode === "files" && !query && parts.length ? [{ label: driveName, onClick: () => foreign ? router.push("/shared") : navigate("") }, ...parts.slice(0, -1).map((part, index) => ({ label: part, onClick: () => navigate(parts.slice(0, index + 1).join("/")) }))] : [];
  function open(entry: Entry) {
    if (entry.type === "folder" && mode !== "bin") navigate(entry.path, entry.org_id);
    else setSelected({ entry, tab: "preview" });
  }
  function showDetails(entry: Entry) { setSelected({ entry, tab: "details" }); }
  async function createFolder(event: FormEvent) {
    event.preventDefault();
    if (!canCreate || !parent || !folderName.trim()) return;
    setBusy(true); setFailure("");
    try {
      await api.post("/v1/entries", { name: folderName.trim(), parent_id: parent, invitees: [] }, { idempotencyKey: true });
      setNewFolder(false); setFolderName(""); await cache.invalidateQueries({ queryKey: ["files"] }); notify.success("Folder created");
    } catch (error) { setFailure(message(error)); } finally { setBusy(false); }
  }
  async function transfer(item: Transfer) {
    const body = new FormData(); body.set("file", item.file, item.file.name);
    body.set("parent_id", item.parent);
    if (item.minutes) body.set("self_destruct_minutes", item.minutes);
    setTransfers(previous => previous.map(t => t.id === item.id ? { ...t, status: "uploading", error: undefined, abort: item.abort } : t));
    try {
      await api.post("/v1/uploads", undefined, { raw: body, signal: item.abort.signal, idempotencyKey: item.id });
      setTransfers(previous => previous.map(t => t.id === item.id ? { ...t, status: "done" } : t));
      await cache.invalidateQueries({ queryKey: ["files"] });
    } catch (error) { setTransfers(previous => previous.map(t => t.id === item.id ? { ...t, status: "failed", error: message(error) } : t)); }
  }
  function upload(files: FileList | File[]) {
    if (!canCreate || !parent) return;
    const added = Array.from(files).map(file => ({ id: crypto.randomUUID(), file, status: "uploading" as const, abort: new AbortController(), parent, minutes: uploadMinutes }));
    setTransfers(previous => [...previous, ...added]);
    // Bound concurrent uploads while retaining a stable idempotency key for each retry.
    void (async () => { for (const item of added) await transfer(item); })();
  }

  const viewSwitch = (
    <span className={styles.viewSwitch}>
      <SegmentedControl size="xs" label="View" value={layout} onValueChange={value => setLayout(value === "grid" ? "grid" : "list")}
        options={[{ value: "list", label: "List" }, { value: "grid", label: "Grid" }]} />
    </span>
  );

  return <>
    <PageBar trail={trail} title={title} actions={
      <div className={styles.barActions}>
        {folder && currentFolder.data && mode === "files" ? <Button variant="ghost" size="sm" onClick={() => showDetails(currentFolder.data)} aria-label="Folder details and sharing"><Info size={16} strokeWidth={2} aria-hidden="true" />Details</Button> : null}
        {mode !== "files" ? viewSwitch : null}
        {canCreate ? <>
          <Button variant="secondary" size="sm" onClick={() => setNewFolder(true)}><FolderPlus size={16} strokeWidth={2} aria-hidden="true" />New Folder</Button>
          <Button size="sm" onClick={() => fileInput.current?.click()}><Upload size={16} strokeWidth={2} aria-hidden="true" />Upload Files</Button>
        </> : null}
      </div>
    } />
    <Page width={mode === "files" || layout === "grid" ? "default" : "narrow"} className={mode === "files" ? `${styles.page} ${styles.drive}` : styles.page}>
      <input ref={fileInput} type="file" multiple hidden onChange={event => { if (event.target.files) upload(event.target.files); event.target.value = ""; }} />
      <div className={styles.intro}>
        {mode === "files" ? (
          <div className={styles.context}>
            <p className={styles.location}>
              <HardDrive size={15} aria-hidden="true" />
              <span>{context.label}{accountLabel ? ` · ${accountLabel}` : ""}{!directory && canCreate ? ` · Uploads go to ${folder || driveName}` : ""}</span>
            </p>
            {canCreate ? (
              <Button variant={uploadMinutes ? "soft" : "ghost"} size="xs" aria-expanded={uploadOptions} aria-controls={uploadOptions ? "upload-options" : undefined} onClick={() => setUploadOptions(!uploadOptions)}>
                <Timer size={14} aria-hidden="true" />{uploadMinutes ? `Uploads delete after ${uploadMinutes} min` : "Upload options"}
              </Button>
            ) : null}
          </div>
        ) : <p className={styles.lead}>{description}</p>}
        <div className={styles.toolbar}>
          <form className={styles.search} role="search" onSubmit={event => { event.preventDefault(); setQuery(search.trim()); }}>
            <SearchField ref={searchInput} hideLabel label="Search files" placeholder={mode === "shared" ? "Search shared files…" : "Search files and contents…"} value={search} onValueChange={value => { setSearch(value); if (!value) setQuery(""); }} />
          </form>
          {mode === "files" && !query ? (
            <FilterToolbar
              label="Drive filters"
              filters={filters}
              addFilter={{
                fields: fileFields,
                onAdd: chip => setFilters(current => [...current.filter(item => item.id !== chip.id), chip]),
              }}
              onRemove={id => setFilters(current => current.filter(item => item.id !== id))}
              onClearAll={() => setFilters([])}
            />
          ) : null}
          {mode === "files" ? viewSwitch : null}
        </div>
        {canCreate && uploadOptions ? (
          <div id="upload-options" className={styles.options}>
            <Input label="Delete uploads permanently after (minutes)" description="Leave empty to keep uploads until you delete them." type="number" min={1} max={43200} placeholder="Keep permanently" value={uploadMinutes} onChange={event => setUploadMinutes(event.target.value)} />
          </div>
        ) : null}
      </div>
      {mode === "shared" ? <div className={styles.filters}>
        <Select label="Shared by" value={from || "all"} onValueChange={value => setFrom(value === "all" ? "" : value)} options={[{ value: "all", label: "Anyone" }, ...(from && !people.data?.items.some(p => p.uuid === from) ? [{ value: from, label: "Selected account" }] : []), ...(people.data?.items ?? []).map(person => ({ value: person.uuid, label: `${person.display_name || person.id} · ${person.id}` }))]} />
        <Select label="Contacts" value={contactFilter || "all"} onValueChange={value => { setContactFilter(value === "all" ? "" : value); if (value === "unsaved") setMinTrust(""); }} options={[{ value: "all", label: "Everyone" }, { value: "saved", label: "Saved contacts" }, { value: "unsaved", label: "Not in contacts" }]} disabled={people.data?.contacts_status !== "connected"} />
        <Input label="Minimum trust" type="number" min={1} max={255} step={1} placeholder="Any trust" value={minTrust} onChange={event => { setMinTrust(event.target.value); if (event.target.value) setContactFilter("saved"); }} disabled={people.data?.contacts_status !== "connected"} />
        {from || contactFilter || minTrust ? <Button variant="ghost" size="sm" onClick={clearFilters}>Clear People Filters</Button> : null}
      </div> : null}
      {mode === "shared" && people.data?.contacts_status === "disconnected" ? <p className={styles.hint}><Link href="/contacts">Connect Silicon Contacts</Link> to filter shared files by saved contacts and trust.</p> : null}
      {mode === "shared" && (people.error || people.data?.contacts_status === "unavailable") ? <p role="status" className={styles.hint}>Contact filters are unavailable. <Button variant="ghost" size="xs" onClick={() => void people.refetch()}>Retry Contacts</Button></p> : null}
      {mode === "files" && filter && !query ? <p className={styles.hint}>Filters apply to the whole drive. Clear them to return to {folder || driveName}.</p> : null}
      {mode === "files" && drives.error ? <ErrorAlert error={drives.error} action={<Button variant="secondary" size="sm" onClick={() => void drives.refetch()}>Retry drives</Button>} /> : null}
      {directory && currentFolder.data?.visibility === "traversal" ? <Alert tone="info" title="Shared items only">You can see the items shared with you in this folder.</Alert> : null}
      {query && !noMatches ? <div className={styles.results} role="status">
        <span>Results for “{query}” {mode === "shared" ? "within files shared with you" : "across files you can access"}.</span>
        <Button size="xs" variant="ghost" onClick={clearSearch}>Clear Search</Button>
      </div> : null}
      {transfers.length > 0 ? <Section id="uploads" title="Uploads" count={transfers.length}>
        <span className="sr-only" aria-live="polite">{transfers.filter(item => item.status === "done").length} of {transfers.length} uploaded</span>
        {transfers.map(item => (
          <Row key={item.id} lead={<Tile>{item.status === "done" ? <Check size={16} strokeWidth={2} /> : item.status === "failed" ? <X size={16} strokeWidth={2} /> : <LoaderCircle className="spin" size={16} strokeWidth={2} />}</Tile>} title={item.file.name} detail={<>{size(item.file.size)} · <span>{item.status === "done" ? "Uploaded" : item.status === "failed" ? "Failed" : "Uploading…"}</span></>} error={item.error}>
            {item.status === "failed" ? <Button size="sm" variant="secondary" onClick={() => void transfer({ ...item, abort: new AbortController() })}>Retry</Button> : null}
            {item.status === "uploading"
              ? <Button size="sm" variant="ghost" aria-label={`Cancel ${item.file.name}`} onClick={() => item.abort.abort()}><X size={16} strokeWidth={2} aria-hidden="true" /></Button>
              : <Button size="sm" variant="ghost" aria-label={`Dismiss ${item.file.name}`} onClick={() => setTransfers(previous => previous.filter(t => t.id !== item.id))}><X size={16} strokeWidth={2} aria-hidden="true" /></Button>}
          </Row>
        ))}
      </Section> : null}
      {pages.error && !pages.isFetchNextPageError ? (
        <ErrorAlert error={pages.error} title={entries.length ? "Couldn’t refresh these files" : "Couldn’t load files"}
          action={<Button variant="secondary" size="sm" onClick={() => void pages.refetch()}>Try Again</Button>} />
      ) : null}
      {currentFolder.error ? (
        <ErrorAlert error={currentFolder.error} title="Couldn’t load folder details"
          action={<Button variant="secondary" size="sm" onClick={() => void currentFolder.refetch()}>Retry folder</Button>} />
      ) : null}
      <div className={styles.dropArea} data-dragging={dragging ? "" : undefined} onDragOver={event => { event.preventDefault(); if (canCreate) setDragging(true); }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); upload(event.dataTransfer.files); }}>
        {dragging && canCreate ? <div className={styles.dropHint} role="status"><FolderUp size={26} aria-hidden="true" />Drop files in {destination}</div> : null}
        {loading ? (
          <SectionSkeleton rows={6} label="Loading your files" />
        ) : empty ? (
          <div className={styles.empty} data-directory={directory || undefined} data-sq="surface">
            {noMatches ? (
              <EmptyState
                title="No matching files"
                description={query ? `No results for “${query}” ${mode === "shared" ? "in Shared with me" : "across files you can access"}.`
                  : mode === "shared" ? "No shares match these people filters." : "No files on this drive match these filters."}
                action={<Button variant="secondary" size="sm" onClick={query ? clearSearch : clearFilters}>
                  {query ? "Clear Search" : "Clear filters"}
                </Button>}
              />
            ) : directory ? (
              <EmptyState
                icon={canCreate ? <FolderUp aria-hidden="true" size={24} /> : undefined}
                title={folder ? "This folder is empty" : "No files yet"}
                description={canCreate ? "Drop files here or create a folder to get started."
                  : "Ask the drive owner for permission to add files here."}
                action={canCreate ? <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()}>Choose files</Button> : undefined}
              />
            ) : mode === "shared" ? (
              <EmptyState title="Nothing shared yet" description="Files and folders that people and Silicons share with you will appear here." />
            ) : mode === "bin" ? (
              <EmptyState title="Nothing in the bin" description="Deleted files and folders can be restored here." />
            ) : (
              <EmptyState title="No recent changes" description="Files you add or edit will appear here." />
            )}
          </div>
        ) : !entries.length ? null : directory ? (
          <DirectoryView key={JSON.stringify([drive, folder])} entries={directoryEntries}
            layout={layout} more={pages.hasNextPage} onOpen={open} onDetails={showDetails} />
        ) : layout === "grid" ? (
          <ul className={styles.grid} aria-label={title}>
            {entries.map(({ entry, people }) => (
              <li key={entry.id}>
                <button type="button" data-sq="surface" className={styles.card} onClick={() => open(entry)}>
                  <FileTile entry={entry} large />
                  <span className={styles.cardName}>{entry.name}</span>
                  <span className={styles.cardDetail}>{entry.type === "folder" ? "Folder" : size(entry.size)}</span>
                  {people ? <SharedFileInfo entry={entry} people={people} /> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Section id="entries" label={title}>
            {entries.map(({ entry, people, driveLabel }) => (
              <ActionItem
                key={entry.id}
                onClick={() => open(entry)}
                lead={<FileTile entry={entry} />}
                title={entry.name}
                detail={people ? <SharedFileInfo entry={entry} people={people} /> : detailFor(entry, mode)}
                end={<span className={styles.updated}>{date(entry.updated_at)}</span>}
              >
                <Button
                  variant="ghost" size="sm"
                  aria-label={driveLabel ? `Details for ${entry.name} in ${driveLabel}’s drive` : `Details for ${entry.name}`}
                  onClick={() => showDetails(entry)}
                >Details</Button>
              </ActionItem>
            ))}
          </Section>
        )}
      </div>
      {pages.isFetchNextPageError && pages.error ? (
        <ErrorAlert error={pages.error} title="Couldn’t load more files"
          action={<Button variant="secondary" size="sm" onClick={() => void pages.fetchNextPage()}>Retry loading more</Button>} />
      ) : (!directory && entries.length > 0) || pages.hasNextPage ? <div className={styles.listFoot}>
        <span>{entries.length} {entries.length === 1 ? "item" : "items"}{pages.hasNextPage ? " loaded" : ""}</span>
        {pages.hasNextPage ? <Button variant="secondary" size="sm" loading={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>Load More</Button> : null}
      </div> : null}
    </Page>
    <Dialog open={newFolder} onOpenChange={setNewFolder}>
      <DialogContent title="New Folder" description={`Create in ${destination}`}>
        <form onSubmit={createFolder} className={styles.form}>
          <Input label="Folder name" value={folderName} onChange={event => setFolderName(event.target.value)} required autoFocus />
          {failure ? <Alert tone="danger" title="The folder was not created">{failure}</Alert> : null}
          <div className={styles.dialogActions}>
            <Button type="button" variant="ghost" onClick={() => setNewFolder(false)}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!canCreate || !folderName.trim()}>Create Folder</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
    {selected ? (
      <EntryDetail
        key={selected.entry.id}
        entry={selected.entry}
        initialTab={selected.tab}
        people={selectedPeople}
        onClose={() => setSelected(null)}
        onChanged={() => { void cache.invalidateQueries({ queryKey: ["files"] }); }}
      />
    ) : null}
  </>;
}
