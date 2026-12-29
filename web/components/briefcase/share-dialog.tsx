"use client";

/** Sharing a file or folder: who to add, who has it already, and whether anyone with the link can open it. */
import { Building2, UsersRound } from "lucide-react";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { Dialog, DialogContent } from "@teamofsilicons/silicon-ui/dialog";
import { LoadNote } from "@/components/foundation/feedback/load-failed";
import { Row, Section, SectionSkeleton, Tile } from "@/components/foundation/page/rows";
import { api } from "@/lib/client/api";
import { accessLabel, date, entryUrl, type Entry, type Grant } from "@/lib/briefcase/types";
import { useAct, useGrants, useLinkAccess, type Act } from "./entry-queries";
import { useShownName } from "./file-facts";
import { LinkAccess } from "./link-access";
import { PersonAvatar, usePerson } from "./person-label";
import { ShareAccess, useShareDraft } from "./share-access";
import styles from "./share-dialog.module.css";

const icon = { size: 16, strokeWidth: 2 } as const;

/** One share: the person's photo, or a team's or organization's tile, then what they may do. */
function GrantRow({ grant, endpoint, busy, minutes, act }: { grant: Grant; endpoint: string; busy: boolean; minutes: string; act: Act }) {
  const type = grant.principal.type;
  const isPerson = type === "carbon" || type === "silicon";
  const person = usePerson({ uuid: grant.principal.id, id: grant.principal.public_id || grant.principal.id, kind: type === "silicon" ? "silicon" : "carbon" }, isPerson);
  const who = isPerson ? person.display_name?.trim() || person.id : grant.principal.name || grant.principal.public_id || grant.principal.id;
  const what = isPerson ? person.id : type === "team" ? "Team" : "Organization";
  return (
    <Row wide
      lead={isPerson ? <PersonAvatar person={person} /> : <Tile>{type === "team" ? <UsersRound {...icon} /> : <Building2 {...icon} />}</Tile>}
      title={who}
      detail={[what, accessLabel(grant.access), grant.expires_at && `Until ${date(grant.expires_at)}`].filter(Boolean).join(" · ")}>
      {grant.expires_at && !grant.pending_review ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => void act(() => api.patch(`${endpoint}/invitations/${grant.id}`, minutes ? { expires_in_minutes: Number(minutes) } : { permanent: true }), minutes ? "Expiry changed" : "Share made permanent")}>{minutes ? "Set new expiry" : "Keep sharing"}</Button> : null}
      <Button variant="ghost" size="sm" disabled={busy} aria-label={`${grant.pending_review ? "Cancel share with" : "Remove access for"} ${who}`} onClick={() => void act(() => api.delete(`${endpoint}/invitations/${grant.id}`), grant.pending_review ? "Offer withdrawn" : "Access removed")}>{grant.pending_review ? "Withdraw" : "Remove"}</Button>
    </Row>
  );
}

export function ShareDialog({ entry, opener, onClose }: { entry: Entry; opener?: HTMLElement | null; onClose: () => void }) {
  const name = useShownName(entry);
  const endpoint = entryUrl(entry.id);
  const draft = useShareDraft(entry.id);
  const { minutes } = draft.value;
  const { act, busy, failure, clear } = useAct(entry.id);
  const link = useLinkAccess(entry);
  const manage = !!link.data?.can_manage;
  const shares = useGrants(entry, manage);
  const grants = shares.data?.pages.flatMap(page => page.items) ?? [];
  const row = (grant: Grant) => <GrantRow key={grant.id} grant={grant} endpoint={endpoint} busy={busy} minutes={minutes} act={act} />;
  const given = grants.filter(grant => !grant.pending_review), waiting = grants.filter(grant => grant.pending_review);
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent title={`Share ${name}`} className={styles.dialog} aria-describedby={undefined}
        onCloseAutoFocus={event => { event.preventDefault(); (opener?.isConnected ? opener : document.getElementById("main"))?.focus({ preventScroll: true }); }}>
        <div className={styles.body}>
          {failure ? <Alert tone="danger" title="That didn’t work" onDismiss={clear}>{failure}</Alert> : null}
          {link.error ? <LoadNote error={link.error} what="sharing" retry={link.refetch} /> : null}
          {link.isPending ? <SectionSkeleton rows={2} label="Loading sharing" /> : null}
          {link.data && !manage ? <p className={styles.text}>Only the owner can share this.</p> : null}
          {manage ? <ShareAccess plain draft={draft} endpoint={endpoint} folder={entry.type === "folder"} busy={busy} act={act} /> : null}
          {shares.error && !link.error ? <LoadNote error={shares.error} what="who has access" retry={shares.refetch} /> : null}
          {given.length ? <Section id="people-with-access" title="People with access" count={given.length}>{given.map(row)}</Section> : null}
          {waiting.length ? <Section id="awaiting-review" title="Waiting for a yes">{waiting.map(row)}</Section> : null}
          {shares.hasNextPage ? <Button variant="secondary" size="sm" loading={shares.isFetchingNextPage} onClick={() => void shares.fetchNextPage()}>More shares</Button> : null}
          {link.data ? <LinkAccess entry={entry} link={link.data} act={act} busy={busy} minutes={minutes} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
