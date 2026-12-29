"use client";

/** What someone may do with an entry, as one button at the end of their line: what it says now, and a menu to change it or
 *  take it away. The browser's own popover, as the three-dot menu is, so it opens over the one it is in. */
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronDown } from "lucide-react";
import { AccountMenuItem, AccountMenuSeparator } from "@teamofsilicons/silicon-ui/account-menu";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { api } from "@/lib/client/api";
import type { Grant } from "@/lib/briefcase/types";
import type { Act } from "./entry-queries";
import { accessOptions } from "./share-access";
import menuStyles from "./entry-actions.module.css";
import styles from "./access-menu.module.css";

export function AccessMenu({ grant, who, says, endpoint, folder, busy, act: run }: { grant: Grant; who: string; says: string; endpoint: string; folder: boolean; busy: boolean; act: Act }) {
  const id = `access${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const one = `${endpoint}/invitations/${grant.id}`;
  // Never disabled while it works, which would drop the keyboard's place.
  const act: Act = async (work, success) => { if (!busy) await run(work, success); };
  const current = [...grant.access].sort().join();
  function onKeyDown(event: KeyboardEvent) {
    if (!["ArrowDown", "ArrowUp"].includes(event.key) || !menu.current?.matches(":popover-open")) return;
    event.preventDefault(); event.stopPropagation();
    const rows = [...menu.current.querySelectorAll<HTMLElement>("button")];
    const at = rows.findIndex(row => row === document.activeElement);
    rows.at(event.key === "ArrowDown" ? (at + 1) % rows.length : Math.max(at, 0) - 1)?.focus();
  }
  /** Sharing again with the same person, team or organization replaces what they may do. */
  const allow = (rights: string, label: string) => act(() => api.post(`${endpoint}/invitations`, { principal: { type: grant.principal.type, id: grant.principal.id }, access: rights.split(","), inherit: grant.inherit }, { idempotencyKey: true }), `${who} ${label.replace("Can", "can")}`);
  return <>
    <Button variant="ghost" size="xs" className={styles.trigger} popoverTarget={id} aria-haspopup="dialog" aria-expanded={open} onKeyDown={onKeyDown}
      style={{ anchorName: `--${id}` } as CSSProperties} aria-label={`${says}, change access for ${who}`}>{says}<ChevronDown size={14} strokeWidth={2} aria-hidden="true" /></Button>
    <div ref={menu} id={id} popover="auto" role="dialog" aria-label={`Access for ${who}`} className={`${menuStyles.menu} ${styles.menu}`} style={{ positionAnchor: `--${id}` } as CSSProperties} onKeyDown={onKeyDown}
      onBeforeToggle={event => { event.stopPropagation(); setOpen(event.newState === "open"); }}>
      {/* A share that ends is always view only, and an offer waits for its answer. */}
      {grant.pending_review ? null : grant.expires_at
        ? <AccountMenuItem onClick={() => void act(() => api.patch(one, { permanent: true }), "This no longer ends")}>Keep for good</AccountMenuItem>
        : accessOptions(folder, true).map(option => { const same = option.value.split(",").sort().join() === current; return <AccountMenuItem key={option.value} current={same} onClick={() => { if (!same) void allow(option.value, option.label); }}>{option.label}</AccountMenuItem>; })}
      {grant.pending_review ? null : <AccountMenuSeparator />}
      <AccountMenuItem className={menuStyles.danger} onClick={() => void act(() => api.delete(one), grant.pending_review ? "Share cancelled" : "Access removed")}>{grant.pending_review ? "Cancel share" : "Remove access"}</AccountMenuItem>
    </div>
  </>;
}
