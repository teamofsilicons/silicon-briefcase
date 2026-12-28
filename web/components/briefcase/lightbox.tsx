"use client";

/** A file over everything, as large as the window lets it be. The files wait behind it, just as they were left. The arrow
 *  keys go through them; Escape, Close or a click beside the file goes back.
 *
 *  Everything in its bar opens the same way: in one popover under its button, or one sheet from the bottom on a
 *  phone. It is the browser's own popover, as the account switcher's is. The file never moves, shrinks or goes behind a second dialog. */
import { useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Info, UserPlus, X } from "lucide-react";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { ButtonLink } from "@teamofsilicons/silicon-ui/button-link";
import { useDirectTransfers } from "@/lib/client/upload";
import { contentUrl, directUrl, entryUrl, type Entry } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import { notify } from "@/lib/notify";
import { DeleteForm, EntryMenu, MoveForm, type RunAction } from "./entry-actions";
import { useEntry } from "./entry-queries";
import { FileFacts, useShownName, type FileContext } from "./file-facts";
import { FileIcon } from "./file-kind";
import { Preview } from "./preview";
import { useShareDraft } from "./share-access";
import { SharePanel } from "./share-panel";
import styles from "./lightbox.module.css";

const icon = { size: 16, strokeWidth: 2, "aria-hidden": true } as const;

type PanelKind = "info" | "share" | "move" | "delete";
const TITLES: Record<PanelKind, string> = { info: "Details", share: "Share", move: "Move to a folder", delete: "Delete permanently" };
const panelId = (kind: PanelKind) => `lightbox-${kind}`;

/** A popover of the bar. The stylesheet puts it under its button, or along the bottom of a phone. Opening one closes the last. */
function BarPanel({ kind, onOpen, children }: { kind: PanelKind; onOpen: (open: boolean) => void; children: ReactNode }) {
  return (
    <div id={panelId(kind)} popover="auto" role="dialog" aria-label={TITLES[kind]} tabIndex={-1} className={styles.panel} data-for={kind}
      onBeforeToggle={event => onOpen(event.newState === "open")}
      onToggle={event => { if (event.newState === "open" && !event.currentTarget.contains(document.activeElement)) event.currentTarget.focus({ preventScroll: true }); }}>
      <header className={styles.panelHead}><h2>{TITLES[kind]}</h2><Button variant="ghost" size="sm" aria-label="Close" title="Close" popoverTarget={panelId(kind)} popoverTargetAction="hide"><X {...icon} /></Button></header>
      {children}
    </div>
  );
}

/** The name in the bar, as a field with the same letters. Enter or leaving it saves; Escape puts the name back. */
function NameField({ entry, name, onDone }: { entry: Entry; name: string; onDone: (renamed: boolean) => void }) {
  const cache = useQueryClient();
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const over = useRef(false);
  function finish(renamed: boolean) { over.current = true; onDone(renamed); }
  async function save() {
    const next = value.trim();
    if (over.current || busy) return;
    if (!next || next === name) return finish(false);
    setBusy(true);
    try {
      await api.patch(entryUrl(entry.id), { name: next }, { idempotencyKey: true });
      cache.setQueryData<Entry>(["entry", entry.id], last => last && { ...last, name: next });
      notify.success("Renamed");
      finish(true);
    } catch (error) { notify.error(error, "Couldn’t rename this"); setBusy(false); }
  }
  function select(event: FocusEvent<HTMLInputElement>) {
    // Typing replaces the name and keeps the file's ending.
    const dot = name.lastIndexOf(".");
    event.currentTarget.setSelectionRange(0, dot > 0 ? dot : name.length);
  }
  return <input autoFocus className={styles.rename} aria-label="Name" value={value} readOnly={busy} autoComplete="off" spellCheck={false}
    onFocus={select} onChange={event => setValue(event.target.value)} onBlur={() => void save()}
    onKeyDown={event => { event.stopPropagation(); if (event.key === "Enter" && !event.nativeEvent.isComposing) void save(); else if (event.key === "Escape") finish(false); }} />;
}

export function Lightbox({ entry: initial, context, index, count, more, opener, step, onAction, onChanged, onClose }: {
  entry: Entry;
  context: FileContext;
  /** Its place among the files on the page. `more`: the page has not loaded them all. */
  index: number;
  count: number;
  more?: boolean;
  opener?: HTMLElement | null;
  step: (by: number) => void;
  /** What the bar does not do itself. */
  onAction: RunAction;
  /** `gone`: it is no longer there to look at. */
  onChanged: (entry: Entry, gone: boolean) => void;
  onClose: () => void;
}) {
  const direct = useDirectTransfers();
  const entry = useEntry(initial);
  const name = useShownName(entry);
  const [open, setOpen] = useState<PanelKind | null>(null);
  // What has been opened for this file stays in its popover while that fades. `times` starts Move afresh each time.
  const [seen, setSeen] = useState<{ id: string; kinds: PanelKind[]; times: number }>({ id: "", kinds: [], times: 0 });
  const [renaming, setRenaming] = useState(false);
  // A share half filled in is kept while its panel is closed.
  const draft = useShareDraft(entry.id);
  const frame = useRef<HTMLDivElement>(null);
  /** Whether the press that is going on closed the panel. It should not close the file as well. */
  const closing = useRef(false);
  const panel = (kind: PanelKind) => frame.current?.querySelector<HTMLElement>(`#${panelId(kind)}`);
  const onOpen = (kind: PanelKind) => (now: boolean) => {
    if (!now) return setOpen(last => last === kind ? null : last);
    setOpen(kind);
    setSeen(last => ({ id: entry.id, kinds: last.id === entry.id ? [...last.kinds, kind] : [kind], times: last.times + 1 }));
  };
  const holds = (kind: PanelKind) => open === kind || (seen.id === entry.id && seen.kinds.includes(kind));
  const run: RunAction = (action, item, anchor) => {
    if (action === "rename") setRenaming(true);
    else if (action === "share" || action === "move" || (action === "delete" && item.self_destruct_at)) panel(action)?.showPopover();
    else onAction(action, item, anchor);
  };
  function go(by: number) {
    setRenaming(false);
    step(by);
    // The arrow just used may have gone, at either end. The keys go on working.
    if (frame.current?.contains(document.activeElement)) frame.current.focus({ preventScroll: true });
  }
  function onKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    // A film's own keys seek in it, and a menu or panel has its own. The details have none, so the files go on.
    if (!(event.target instanceof HTMLElement) || !frame.current?.contains(event.target) || event.target.closest(`video, audio, input, [popover]:not(#${panelId("info")})`)) return;
    if (event.key === "ArrowLeft") go(-1); else if (event.key === "ArrowRight") go(1);
  }
  /** The dialog hears Escape before the browser closes its popover, and would close the file with it. */
  function onEscape(event: globalThis.KeyboardEvent) {
    // Pressed in something over the file, such as the search: that closes, and the file stays.
    if (event.target instanceof Element && event.target !== document.body && !frame.current?.contains(event.target)) return event.preventDefault();
    // A menu can be open in a panel, and closes first.
    const front = [...frame.current?.querySelectorAll<HTMLElement>(":popover-open") ?? []].at(-1);
    if (!front && !renaming) return;
    event.preventDefault();
    // An open list of people closes first.
    if (!front || (event.target instanceof Element && event.target.closest("[role='combobox'][aria-expanded='true']"))) return;
    front.hidePopover();
    if (document.activeElement === document.body) frame.current?.focus({ preventScroll: true });
  }
  /** Going on to another file leaves the details open: a button that points at an open popover does not close it. */
  const keeps = open === "info" ? { popoverTarget: panelId("info"), popoverTargetAction: "show" as const } : {};
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.scrim} />
        <Dialog.Content ref={frame} className={styles.lightbox} aria-describedby={undefined} tabIndex={-1} onKeyDown={onKey}
          onOpenAutoFocus={event => { event.preventDefault(); frame.current?.focus({ preventScroll: true }); }}
          onEscapeKeyDown={onEscape}
          onCloseAutoFocus={event => {
            event.preventDefault();
            if (opener?.isConnected) opener.focus({ preventScroll: true });
            // Details that moved on to another file have taken focus already.
            else if (document.activeElement === document.body) document.getElementById("main")?.focus({ preventScroll: true });
          }}>
          <header className={styles.bar}>
            <FileIcon entry={entry} size="quiet" />
            <Dialog.Title className={renaming ? "sr-only" : styles.name} title={entry.name}>{name}</Dialog.Title>
            {renaming ? <NameField key={entry.id} entry={entry} name={name} onDone={renamed => { setRenaming(false); frame.current?.focus({ preventScroll: true }); if (renamed) onChanged(entry, false); }} /> : null}
            <span className={styles.count} aria-live="polite">{count > 1 ? `${index + 1} of ${count}${more ? "+" : ""}` : ""}</span>
            <div className={styles.tools}>
              <span className={styles.wide}>
                <Button variant="ghost" size="sm" aria-label="Share" title="Share" data-panel="share" aria-haspopup="dialog" aria-expanded={open === "share"} popoverTarget={panelId("share")}><UserPlus {...icon} /></Button>
                <ButtonLink href={directUrl(contentUrl(entry.id, true), direct)} variant="ghost" size="sm" aria-label="Download" title="Download"><Download {...icon} /></ButtonLink>
              </span>
              <Button variant="ghost" size="sm" aria-label="Details" title="Details" data-panel="info" aria-haspopup="dialog" aria-expanded={open === "info"} popoverTarget={panelId("info")}><Info {...icon} /></Button>
              <span className={styles.more}><EntryMenu entry={entry} onAction={run} within="lightbox" /></span>
              <Button variant="ghost" size="sm" aria-label="Close" title="Close" onClick={onClose}><X {...icon} /></Button>
            </div>
          </header>
          <div className={styles.canvas} onPointerDownCapture={() => { closing.current = !!frame.current?.querySelector(":popover-open"); }} onClick={event => { if (!closing.current && event.target instanceof Element && !event.target.closest("img, video, audio, button, [data-look='sheet']")) onClose(); }}>
              <div className={styles.file}><Preview key={entry.id} entry={entry} fill /></div>
              {count > 1 ? <>
                <Button className={styles.previous} {...keeps} variant="ghost" size="sm" aria-label="Previous file" title="Previous" disabled={index <= 0} onClick={() => go(-1)}><ChevronLeft {...icon} size={20} /></Button>
                <Button className={styles.next} {...keeps} variant="ghost" size="sm" aria-label="Next file" title="Next" disabled={index >= count - 1} onClick={() => go(1)}><ChevronRight {...icon} size={20} /></Button>
              </> : null}
            </div>
          <BarPanel kind="info" onOpen={onOpen("info")}>{holds("info") ? <FileFacts key={entry.id} entry={entry} context={context} onLeave={onClose} onManage={() => panel("share")?.showPopover()} /> : null}</BarPanel>
          <BarPanel kind="share" onOpen={onOpen("share")}>{holds("share") ? <SharePanel key={entry.id} entry={entry} owner={context.owner} draft={draft} /> : null}</BarPanel>
          <BarPanel kind="move" onOpen={onOpen("move")}>{holds("move") ? <MoveForm key={`${entry.id}-${seen.times}`} entry={entry} close={() => panel("move")?.hidePopover()} done={title => { notify.success(title); panel("move")?.hidePopover(); onChanged(entry, false); }} /> : null}</BarPanel>
          <BarPanel kind="delete" onOpen={onOpen("delete")}>{holds("delete") ? <DeleteForm key={`${entry.id}-${seen.times}`} entry={entry} close={() => panel("delete")?.hidePopover()} done={title => { notify.success(title); panel("delete")?.hidePopover(); onChanged(entry, true); }} /> : null}</BarPanel>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
