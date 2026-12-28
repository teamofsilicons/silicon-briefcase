"use client";

/** The three dots at the end of a row: what can be done to it, in the browser's own popover with the account switcher's
 *  rows (AccountMenuItem). Its button opens and closes it, and Escape, a choice or a press outside closes it. */
import { useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@teamofsilicons/silicon-ui/button";
import styles from "./entry-actions.module.css";

/** `name` is what the row is about, so each button is told apart when read out. */
export function RowMenu({ name, className, trigger, children }: { name: string; className?: string; trigger?: Ref<HTMLButtonElement>; children: ReactNode }) {
  const id = `actions${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // A long list has many menus. Each is empty until it is first opened.
  const [used, setUsed] = useState(false);
  function onKeyDown(event: KeyboardEvent) {
    if (!["Escape", "ArrowDown", "ArrowUp"].includes(event.key) || !menu.current?.matches(":popover-open")) return;
    // A sheet or dialog around the menu would take Escape too.
    event.preventDefault(); event.stopPropagation();
    if (event.key === "Escape") return menu.current.hidePopover();
    // Tab goes through the rows by itself. The arrows do too, round and round.
    const rows = [...menu.current.querySelectorAll<HTMLElement>("button, a")];
    const at = rows.findIndex(row => row === document.activeElement);
    rows.at(event.key === "ArrowDown" ? (at + 1) % rows.length : Math.max(at, 0) - 1)?.focus();
  }
  return <>
    <Button ref={trigger} variant="ghost" size="sm" className={className} popoverTarget={id} aria-haspopup="dialog" aria-expanded={open} onKeyDown={onKeyDown}
      style={{ anchorName: `--${id}` } as CSSProperties} aria-label={`Actions for ${name}`} title="Actions"><MoreHorizontal size={16} strokeWidth={2} aria-hidden="true" /></Button>
    {/* Closed before the choice runs, so focus is back on the button before anything else opens and takes it. */}
    <div ref={menu} id={id} popover="auto" role="dialog" aria-label="Actions" className={styles.menu} style={{ positionAnchor: `--${id}` } as CSSProperties} onKeyDown={onKeyDown}
      onClickCapture={event => { if ((event.target as Element).closest("button, a")) menu.current?.hidePopover(); }}
      onBeforeToggle={event => { if (event.newState === "open") setUsed(true); setOpen(event.newState === "open"); }}>
      {used ? children : null}
    </div>
  </>;
}
