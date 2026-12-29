"use client";

/** Whether anyone with the link can open an entry: a switch at the end of its line, and while it is on, the link,
 *  which copies wherever it is pressed. The same in the lightbox's popover and the share dialog. */
import { useState } from "react";
import { CopyButton } from "@teamofsilicons/silicon-ui/copy-button";
import { Switch } from "@teamofsilicons/silicon-ui/switch";
import { api } from "@/lib/client/api";
import { date, entryUrl, type Entry, type LinkAccess as Link } from "@/lib/briefcase/types";
import type { Act } from "./entry-queries";
import { LinkMark } from "./file-facts";
import styles from "./link-access.module.css";

/** `minutes`: how long the link lasts once it is turned on. Without it, until it is turned off. */
export function LinkAccess({ entry, link, act, busy, minutes, className }: { entry: Entry; link: Link; act: Act; busy: boolean; minutes?: string; className?: string }) {
  // Moves at once, and back if it could not be changed.
  const [next, setNext] = useState<boolean | null>(null);
  async function change(enabled: boolean) {
    if (busy) return;
    setNext(enabled);
    await act(() => api.put(entryUrl(entry.id, "/link-access"), { enabled, ...(enabled && minutes ? { expires_in_minutes: Number(minutes) } : {}) }), enabled ? "Anyone with the link can view it now" : "The link is off");
    setNext(null);
  }
  // One line, like a person's: who, what they may do, and the control. A second only when there is more to it.
  const more = link.effective && link.expires_at ? `Until ${date(link.expires_at)}` : link.effective && !link.enabled ? "Its folder is shared by link" : "";
  return (
    <section className={[styles.link, className].filter(Boolean).join(" ")} aria-label="Link access">
      <div className={styles.row}>
        <LinkMark />
        <div className={styles.words}><p>Anyone with the link</p>{more ? <p className={styles.more}>{more}</p> : null}</div>
        {next ?? link.effective ? <span className={styles.more}>Can view</span> : link.can_manage ? null : <span className={styles.more}>No access</span>}
        {link.can_manage ? <Switch className={styles.switch} aria-label="Anyone with the link can view" checked={next ?? link.enabled} onCheckedChange={enabled => void change(enabled)} /> : null}
      </div>
      {link.url ? <div className={styles.address}><span title={link.url}>{link.url.replace(/^https?:\/\//, "")}</span><CopyButton className={styles.copy} iconOnly variant="plain" value={link.url} label="Copy Link" /></div> : null}
    </section>
  );
}
