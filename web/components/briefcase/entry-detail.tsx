"use client";

/**
 * A file's or folder's details, on one page beside the files, which stay usable. A small preview opens the lightbox. Under
 * 1024px there is no room beside the files, so the same content opens in Silicon UI's bottom Drawer.
 */
import { useEffect, useEffectEvent, useRef } from "react";
import { Download, FolderOpen, Maximize2, RotateCcw, UserPlus, X } from "lucide-react";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { ButtonLink } from "@teamofsilicons/silicon-ui/button-link";
import { Drawer, DrawerContent } from "@teamofsilicons/silicon-ui/drawer";
import { systemFolder } from "@/lib/briefcase/directory";
import { useDirectTransfers } from "@/lib/client/upload";
import { contentUrl, directUrl, date, size, type Entry } from "@/lib/briefcase/types";
import { useSessionView } from "@/lib/client/session";
import { Mark } from "./directory-view";
import { EntryMenu, type RunAction } from "./entry-actions";
import { useEntry } from "./entry-queries";
import { FileFacts, useShownName, type FileContext } from "./file-facts";
import { FileIcon, kindOf } from "./file-kind";
import { Preview } from "./preview";
import styles from "./entry-detail.module.css";

const icon = { size: 16, strokeWidth: 2, "aria-hidden": true } as const;

/** Layers over the page. Some stay in the document while closed, so check that one is showing. */
const LAYERS = ":is([role='dialog'], [role='alertdialog']):not([aria-modal='false']), [role='menu'], [role='listbox'], :popover-open:not([role='tooltip'])";

export function EntryDetail({ entry: initial, context, narrow, here, opener, onAction, onClose }: {
  entry: Entry;
  context: FileContext;
  /** There is no room beside the files. The page says so, so that both change at once. */
  narrow: boolean;
  /** It is the folder already being looked at, so there is nothing to open. */
  here?: boolean;
  /** Where focus returns when the details close: the control that opened them. */
  opener?: HTMLElement | null;
  onAction: RunAction;
  onClose: () => void;
}) {
  const direct = useDirectTransfers();
  const entry = useEntry(initial);
  const name = useShownName(entry);
  const { account } = useSessionView();
  const closeButton = useRef<HTMLButtonElement>(null);
  const returnFocus = () => (opener?.isConnected ? opener : document.getElementById("main"))?.focus({ preventScroll: true });
  const close = () => { onClose(); returnFocus(); };
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    // A menu, list or dialog open over the page takes Escape first. Native popovers close without preventing it.
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if ([...document.querySelectorAll(LAYERS)].some(layer => layer.getClientRects().length > 0)) return;
    close();
  });
  // Beside the files, focus moves in on open. The drawer looks after its own focus and Escape.
  useEffect(() => {
    if (narrow) return;
    // A menu that opened the details holds focus until it has closed, one frame later.
    const frame = requestAnimationFrame(() => closeButton.current?.focus({ preventScroll: true }));
    document.addEventListener("keydown", onEscape);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("keydown", onEscape); };
  }, [narrow]);

  const file = entry.type === "file", system = systemFolder(entry);
  const about = system ? "Used by your apps" : file ? `${kindOf(entry).label} · ${size(entry.size)}` : "Folder";
  const run = (action: "open" | "share" | "restore") => (event: { currentTarget: HTMLElement }) => onAction(action, entry, event.currentTarget);
  const menu = <EntryMenu entry={entry} onAction={onAction} within="details" />;
  const content = <>
    <div className={styles.lead}>
      {entry.deleted_at ? null : file ? (
        <div className={styles.picture}>
          {/* Opening someone's file goes in its history, so theirs is not read until it is opened. */}
          <div className={styles.preview} inert>{account?.uuid === entry.org_id ? <Preview entry={entry} fill /> : <span className={styles.mark}><FileIcon entry={entry} size="large" /></span>}</div>
          <button type="button" className={styles.enlarge} aria-label={`Open ${name}`} onClick={run("open")}><span><Maximize2 {...icon} /></span></button>
        </div>
      ) : null}
      {narrow ? null : (
        <div className={styles.named}>
          {file && !entry.deleted_at ? null : <Mark entry={entry} quiet />}
          <div><h2 id="entry-detail-title" className={styles.name}>{name}</h2><p id="entry-detail-description" className={styles.about}>{about}</p></div>
        </div>
      )}
      {entry.deleted_at ? <>
        <p className={styles.about}>Deleted {date(entry.deleted_at)}. After 45 days in the bin, it’s gone for good.</p>
        <div className={styles.actions}><Button variant="secondary" size="sm" onClick={run("restore")}><RotateCcw {...icon} />Restore</Button></div>
      </> : (
        <div className={styles.actions}>
          {file || here ? null : <Button variant="secondary" size="sm" onClick={run("open")}><FolderOpen {...icon} />Open</Button>}
          {system ? null : <Button variant="secondary" size="sm" onClick={run("share")}><UserPlus {...icon} />Share</Button>}
          <ButtonLink href={directUrl(contentUrl(entry.id, true), direct)} variant="secondary" size="sm"><Download {...icon} />Download</ButtonLink>
          {narrow ? <span className={styles.more}>{menu}</span> : null}
        </div>
      )}
    </div>
    <FileFacts entry={entry} context={context} onManage={() => onAction("share", entry, document.activeElement instanceof HTMLElement ? document.activeElement : null)} />
  </>;

  if (narrow) return (
    <Drawer open onOpenChange={open => { if (!open) onClose(); }}>
      <DrawerContent side="bottom" className={styles.drawer} title={name} description={about}
        onCloseAutoFocus={event => { event.preventDefault(); returnFocus(); }}>
        <div className={styles.body}>{content}</div>
      </DrawerContent>
    </Drawer>
  );

  return <aside className={styles.panel} role="dialog" aria-modal="false" aria-labelledby="entry-detail-title" aria-describedby="entry-detail-description">
    <header className={styles.head}>
      <p>Details</p>
      <div className={styles.tools}>{menu}<Button ref={closeButton} variant="ghost" size="sm" aria-label="Close details" title="Close" onClick={close}><X {...icon} /></Button></div>
    </header>
    <div className={styles.body}>{content}</div>
  </aside>;
}
