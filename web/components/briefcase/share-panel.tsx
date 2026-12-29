"use client";

/** Sharing in little, for the lightbox's popover: add someone, who has it, and the link. The rest of the form comes once
 *  someone is chosen. The share dialog on the file pages has the same with more room. */
import { useState } from "react";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { entryUrl, type Account, type Entry } from "@/lib/briefcase/types";
import { AccessMenu } from "./access-menu";
import { useAct, useGrants, useLinkAccess } from "./entry-queries";
import { GrantLine, Holders } from "./file-facts";
import { LinkAccess } from "./link-access";
import { ShareAccess, type ShareDraft } from "./share-access";
import styles from "./share-panel.module.css";

export function SharePanel({ entry, owner, draft }: { entry: Entry; owner?: Account; draft: ShareDraft }) {
  const [now] = useState(() => new Date());
  const endpoint = entryUrl(entry.id);
  const { act, busy, failure, clear } = useAct(entry.id);
  const link = useLinkAccess(entry);
  const manage = !!link.data?.can_manage;
  const shares = useGrants(entry, manage);
  const grants = shares.data?.pages.flatMap(page => page.items) ?? [];
  return (
    <div className={styles.panel}>
      {failure ? <Alert tone="danger" title="That didn’t work" onDismiss={clear}>{failure}</Alert> : null}
      {manage ? <ShareAccess plain small draft={draft} endpoint={endpoint} folder={entry.type === "folder"} busy={busy} act={act} /> : null}
      {link.data && !manage ? <p className={styles.text}>Only the owner can share this.</p> : null}
      <ul className={styles.list} aria-label="Who has access">
        <Holders entry={entry} owner={owner} />
        {grants.map(grant => <GrantLine key={grant.id} grant={grant} now={now}>{(who, says) => <AccessMenu grant={grant} who={who} says={says} endpoint={endpoint} folder={entry.type === "folder"} busy={busy} act={act} />}</GrantLine>)}
      </ul>
      {link.isPending || (manage && shares.isPending) ? <p className={styles.text}>Checking who else…</p> : null}
      {link.error || shares.error ? <div className={styles.retry}><p className={styles.text}>We can’t show who else has access right now.</p><Button variant="ghost" size="xs" onClick={() => void (link.error ? link : shares).refetch()}>Try again</Button></div> : null}
      {shares.hasNextPage ? <Button variant="secondary" size="sm" loading={shares.isFetchingNextPage} onClick={() => void shares.fetchNextPage()}>More people</Button> : null}
      {link.data ? <LinkAccess className={styles.foot} entry={entry} link={link.data} act={act} busy={busy} /> : null}
    </div>
  );
}
