"use client";

/**
 * What the three-dot menu can do to a file or folder: open, share, copy its link, download, rename, move, see its
 * details and move it to the bin, or bring it back from there. The menu shows only what this account may do to that entry; the
 * folders Briefcase keeps for apps stay as they are, so theirs is short.
 */
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Download, Eye, Folder, FolderInput, FolderOpen, Info, Link2, PencilLine, RotateCcw, Trash2, UserPlus } from "lucide-react";
import { AccountMenuItem, AccountMenuSeparator } from "@teamofsilicons/silicon-ui/account-menu";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Breadcrumb } from "@teamofsilicons/silicon-ui/breadcrumb";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { Dialog, DialogContent } from "@teamofsilicons/silicon-ui/dialog";
import { HoldToConfirm } from "@teamofsilicons/silicon-ui/hold-to-confirm";
import { Input } from "@teamofsilicons/silicon-ui/input";
import { LoadNote } from "@/components/foundation/feedback/load-failed";
import { ActionItem, Section, SectionSkeleton, Tile } from "@/components/foundation/page/rows";
import { useDirectTransfers } from "@/lib/client/upload";
import { contentUrl, directUrl, entryUrl, message, type Entry, type EntryPage } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import { notify } from "@/lib/notify";
import { systemFolder } from "@/lib/briefcase/directory";
import { clearName } from "@/lib/briefcase/file-names";
import { useEntryName, usePlaces } from "./apps";
import { RowMenu } from "./row-menu";
import styles from "./entry-actions.module.css";

export type EntryAction = "open" | "share" | "copy" | "rename" | "move" | "details" | "delete" | "restore";
/** `opener` is the control to return focus to, when it is not the one that has focus. */
export type RunAction = (action: EntryAction, entry: Entry, opener?: HTMLElement | null) => void;

const icon = { size: 16, strokeWidth: 2, "aria-hidden": true } as const;

/** `where` tells apart files of the same name from different people. `within` is
 *  where the menu is, when that already shows the file or its details. */
export function EntryMenu({ entry, onAction, className, where, within }: { entry: Entry; onAction: RunAction; className?: string; where?: string; within?: "lightbox" | "details" }) {
  const direct = useDirectTransfers();
  const own = useEntryName(entry);
  const name = entry.type === "file" ? clearName(own) : own;
  const system = systemFolder(entry);
  const trigger = useRef<HTMLButtonElement>(null);
  const choose = (action: EntryAction) => onAction(action, entry, trigger.current);
  const canUpdate = !system && entry.effective_access.includes("update");
  const canDelete = !system && entry.effective_access.includes("delete");
  const folder = entry.type === "folder";
  const row = (action: EntryAction, mark: ReactNode, label: string) => <AccountMenuItem icon={mark} onClick={() => choose(action)}>{label}</AccountMenuItem>;
  return (
    <RowMenu name={`${name}${where ? ` in ${where}` : ""}`} trigger={trigger} className={className}>
      {entry.deleted_at ? <>
        {row("restore", <RotateCcw {...icon} />, "Restore")}
        {within ? null : row("details", <Info {...icon} />, "View details")}
      </> : <>
        {within === "lightbox" ? null : row("open", folder ? <FolderOpen {...icon} /> : <Eye {...icon} />, folder ? "Open folder" : "Preview")}
        {system ? null : row("share", <UserPlus {...icon} />, "Share")}
        {row("copy", <Link2 {...icon} />, "Copy link")}
        <AccountMenuItem icon={<Download {...icon} />} href={directUrl(contentUrl(entry.id, true), direct)}>Download</AccountMenuItem>
        <AccountMenuSeparator />
        {canUpdate ? row("rename", <PencilLine {...icon} />, "Rename") : null}
        {canUpdate ? row("move", <FolderInput {...icon} />, "Move to folder") : null}
        {within ? null : row("details", <Info {...icon} />, "View details")}
        {canDelete ? <AccountMenuSeparator /> : null}
        {canDelete ? <AccountMenuItem className={styles.danger} icon={<Trash2 {...icon} />} onClick={() => choose("delete")}>{entry.self_destruct_at ? "Delete permanently" : "Move to bin"}</AccountMenuItem> : null}
      </>}
    </RowMenu>
  );
}

type Pending = { action: "rename" | "move" | "delete"; entry: Entry; opener?: HTMLElement | null };
type FormProps = { entry: Entry; close: () => void; done: (title: string) => void };

function RenameForm({ entry, close, done }: FormProps) {
  const [name, setName] = useState(entry.name);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function rename(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setFailure("");
    try { await api.patch(entryUrl(entry.id), { name: name.trim() }, { idempotencyKey: true }); done("Renamed"); }
    catch (error) { setFailure(message(error)); setBusy(false); }
  }
  return (
    <form onSubmit={rename} className={styles.form}>
      <Input label="Name" value={name} required onChange={event => setName(event.target.value)} />
      {failure ? <Alert tone="danger" title="Couldn’t rename this">{failure}</Alert> : null}
      <div className={styles.actions}>
        <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
        <Button type="submit" loading={busy} disabled={!name.trim() || name.trim() === entry.name}>Rename</Button>
      </div>
    </form>
  );
}

export function MoveForm({ entry, close, done }: FormProps) {
  const home = entry.path.split("/").slice(0, -1).join("/");
  const [path, setPath] = useState(home);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const folders = useInfiniteQuery({
    queryKey: ["move-folders", entry.org_id, path], initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.get<EntryPage>("/v1/entries", { query: { drive: entry.org_id, path, cursor: pageParam }, signal }),
    getNextPageParam: last => last.next_cursor ?? undefined,
  });
  // A folder cannot go inside itself, so it is not offered.
  const items = folders.data?.pages.flatMap(page => page.items).filter(item => item.type === "folder" && item.id !== entry.id) ?? [];
  const parts = path.split("/").filter(Boolean);
  const named = usePlaces([path, ...items.map(item => item.path)]);
  const labels = named(path);
  async function move() {
    setBusy(true); setFailure("");
    try {
      const target = await api.get<Entry>(`/v1/paths/${[entry.org_id, ...parts].map(encodeURIComponent).join("/")}`);
      await api.patch(entryUrl(entry.id), { parent_id: target.id }, { idempotencyKey: true });
      done(`Moved to ${labels.at(-1) ?? "the top level"}`);
    } catch (error) { setFailure(message(error)); setBusy(false); }
  }
  return (
    <div className={styles.form}>
      <Breadcrumb ariaLabel="Destination" maxItems={3} items={[{ label: "Top level", onClick: () => setPath("") }, ...parts.map((part, index) => ({ label: labels[index] ?? part, onClick: () => setPath(parts.slice(0, index + 1).join("/")) }))]} />
      <div className={styles.folders}>
        {folders.error ? <LoadNote error={folders.error} what="your folders" retry={folders.refetch} />
          : folders.isPending ? <SectionSkeleton rows={3} label="Loading folders" />
          : items.length ? <Section id="move-folders" label="Folders">{items.map(item => <ActionItem key={item.id} onClick={() => setPath(item.path)} lead={<Tile><Folder {...icon} /></Tile>} title={named(item.path).at(-1) ?? item.name} />)}</Section>
          : <p className={styles.none}>No folders here.</p>}
        {folders.hasNextPage ? <Button variant="ghost" size="sm" loading={folders.isFetchingNextPage} onClick={() => void folders.fetchNextPage()}>More folders</Button> : null}
      </div>
      {failure ? <Alert tone="danger" title="Couldn’t move this">{failure}</Alert> : null}
      <div className={styles.actions}>
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button loading={busy} disabled={path === home || path === "apps"} onClick={() => void move()}>Move here</Button>
      </div>
    </div>
  );
}

export function DeleteForm({ entry, close, done }: FormProps) {
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  async function remove() {
    setBusy(true); setFailure("");
    try { await api.delete(entryUrl(entry.id)); done("Deleted permanently"); }
    catch (error) { setFailure(message(error)); setBusy(false); }
  }
  return (
    <div className={styles.form}>
      {failure ? <Alert tone="danger" title="Couldn’t delete this">{failure}</Alert> : null}
      <div className={styles.actions}>
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <HoldToConfirm label="Hold to delete" tone="danger" disabled={busy} confirmed={busy} onConfirm={() => void remove()} />
      </div>
    </div>
  );
}

const TITLES = { rename: "Rename", move: "Move", delete: "Delete" };

/** Does what the menu asks. `show` opens an entry or its details; `changed` runs after a change, `gone` when it left. */
export function useEntryActions({ show, changed }: { show: (entry: Entry, view: "open" | "sharing" | "details", opener?: HTMLElement | null) => void; changed: (entry: Entry, gone: boolean) => void }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const close = () => setPending(null);
  async function toBin(entry: Entry) {
    try {
      await api.delete(entryUrl(entry.id));
      changed(entry, true);
      notify.success(`${entry.name} moved to the bin`, "You can bring it back for 45 days.", { label: "Undo", onClick: () => void restore(entry) });
    } catch (error) { notify.error(error, `Couldn’t delete ${entry.name}`); }
  }
  async function restore(entry: Entry) {
    try { await api.post(`/v1/bin/${entry.id}/restore`, {}); changed(entry, !!entry.deleted_at); notify.success(`${entry.name} is back`); }
    catch (error) { notify.error(error, `Couldn’t restore ${entry.name}`); }
  }
  async function copy(entry: Entry) {
    try { await navigator.clipboard.writeText(entry.permanent_url); notify.success("Link copied", "Only people with access can open it."); }
    catch { notify.warning("Couldn’t copy the link", entry.permanent_url); }
  }
  const run: RunAction = (action, entry, opener) => {
    if (action === "open" || action === "details") show(entry, action, opener);
    else if (action === "share") show(entry, "sharing", opener);
    else if (action === "copy") void copy(entry);
    else if (action === "restore") void restore(entry);
    else if (action === "delete" && !entry.self_destruct_at) void toBin(entry);
    else setPending({ action, entry, opener });
  };
  const Form = pending?.action === "rename" ? RenameForm : pending?.action === "move" ? MoveForm : DeleteForm;
  const dialog = (
    <Dialog open={!!pending} onOpenChange={open => { if (!open) close(); }}>
      {pending ? (
        <DialogContent title={`${TITLES[pending.action]} ${pending.entry.name}`}
          description={pending.action === "move" ? "Choose where to put it." : pending.action === "delete" ? "This deletes it for good. You can’t bring it back." : undefined}
          onOpenAutoFocus={event => {
            const field = event.currentTarget instanceof HTMLElement ? event.currentTarget.querySelector("input") : null;
            if (!field) return;
            // Typing replaces the name and keeps the file's ending.
            event.preventDefault();
            field.focus();
            const dot = pending.entry.type === "file" ? field.value.lastIndexOf(".") : -1;
            field.setSelectionRange(0, dot > 0 ? dot : field.value.length);
          }}
          onCloseAutoFocus={event => { event.preventDefault(); (pending.opener?.isConnected ? pending.opener : document.getElementById("main"))?.focus({ preventScroll: true }); }}>
          <Form entry={pending.entry} close={close} done={title => { notify.success(title); close(); changed(pending.entry, pending.action !== "rename"); }} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
  return { run, dialog };
}
