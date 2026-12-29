"use client";

/**
 * Reviewing shares. Settings holds the choice (does a share from someone new wait?) and who never has to; what waits is at
 * the top of Shared with me, where it goes once accepted, and in the bell (inbox.tsx).
 */
import Link from "next/link";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRoundCheck, UserRoundX, X } from "lucide-react";
import { AccountMenuItem } from "@teamofsilicons/silicon-ui/account-menu";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { Switch } from "@teamofsilicons/silicon-ui/switch";
import { Inbox } from "kubai-icons-react/duotone";
import { Row, Section, SectionSkeleton, SettingIcon } from "@/components/foundation/page/rows";
import { ErrorAlert } from "@/components/foundation/feedback/error-alert";
import { LoadNote } from "@/components/foundation/feedback/load-failed";
import { type Account, type Drive, accessLabel, date } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import { notify } from "@/lib/notify";
import type { Person } from "@/lib/briefcase/people";
import { clearName } from "@/lib/briefcase/file-names";
import { briefcaseHref, siliconName } from "@/lib/briefcase/directory";
import { PersonAvatar, shownName, usePerson } from "./person-label";
import { RecipientPicker } from "./recipient-picker";
import { RowMenu } from "./row-menu";
import styles from "./people.module.css";
import menuStyles from "./entry-actions.module.css";

export type Offer = { id: string; name: string; type: "file" | "folder"; sender: Account; access: string[]; inherit: boolean; expires_at: string | null };
type ReviewPage = { items: Offer[]; allowed_senders: Account[]; next_cursor: string | null };
type Action = { decision: "accept" | "allow_sender" | "dismiss" | "remove_sender" | "add_sender"; id: string };
const resultMessage = { add_sender: "They can always share now", accept: "Accepted", allow_sender: "They can always share now", dismiss: "Dismissed", remove_sender: "Removed" };

/** Whether anyone may share with this account, or new people wait first. */
export function useIncomingShares(drive: string) {
  const cache = useQueryClient();
  const path = `/v1/accounts/${encodeURIComponent(drive)}/incoming-shares`, queryKey = ["incoming-shares", drive];
  const rule = useQuery({ queryKey, queryFn: ({ signal }) => api.get<{ allow_from_anyone: boolean }>(path, { signal }), enabled: !!drive });
  const save = useMutation({
    mutationFn: async (allow_from_anyone: boolean) => {
      await cache.cancelQueries({ queryKey });
      return api.put<{ allow_from_anyone: boolean }>(path, { allow_from_anyone });
    },
    onSuccess: saved => { cache.setQueryData(queryKey, saved); notify.success(saved.allow_from_anyone ? "Anyone can share now" : "New people need your OK now"); },
  });
  return { rule, save, reviews: rule.data ? !rule.data.allow_from_anyone : undefined };
}

const icon = { size: 16, strokeWidth: 2, "aria-hidden": true } as const;
/** A saved contact's name and photo, or the sender's own. */
export function useSender(account: Account) {
  const person = usePerson({ ...account, id: account.id || account.uuid });
  return { person, name: shownName(person) };
}

function OfferRow({ offer, busy, decide }: { offer: Offer; busy: boolean; decide: (decision: Action["decision"], id: string) => void }) {
  const { person, name } = useSender(offer.sender);
  // Anyone can choose any name, so the ID is here to decide by.
  const detail = [person.id, accessLabel(offer.access), offer.type === "folder" && offer.inherit ? "Includes contents" : null, offer.expires_at ? `Until ${date(offer.expires_at)}` : null].filter(Boolean).join(" · ");
  return <Row lead={<PersonAvatar person={person} />} title={`${name} wants to share ${clearName(offer.name)}`} detail={detail} wrap>
    <Button size="sm" variant="secondary" disabled={busy} aria-label={`Accept ${offer.name}`} onClick={() => decide("accept", offer.id)}>Accept</Button>
    <RowMenu name={offer.name}>
      <AccountMenuItem icon={<UserRoundCheck {...icon} />} onClick={() => decide("allow_sender", offer.id)}>{`Always allow ${name}`}</AccountMenuItem>
      <AccountMenuItem icon={<X {...icon} />} onClick={() => decide("dismiss", offer.id)}>Dismiss</AccountMenuItem>
    </RowMenu>
  </Row>;
}

function SenderRow({ sender, remove }: { sender: Account; remove: () => void }) {
  const { person, name } = useSender(sender);
  return <Row lead={<PersonAvatar person={person} />} title={name} detail={person.id}>
    <RowMenu name={name}><AccountMenuItem className={menuStyles.danger} icon={<UserRoundX {...icon} />} onClick={remove}>Stop allowing</AccountMenuItem></RowMenu>
  </Row>;
}

/** What waits for an account, who may always share with it, and deciding on either. */
export function useShareReview(drive: string, onAdded?: () => void) {
  const cache = useQueryClient();
  const base = `/v1/accounts/${encodeURIComponent(drive)}/share-review`;
  const query = useInfiniteQuery({
    queryKey: ["share-review", drive], initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.get<ReviewPage>(base, { query: { cursor: pageParam }, signal }),
    getNextPageParam: last => last.next_cursor ?? undefined, refetchInterval: 30000,
  });
  const action = useMutation({
    mutationFn: ({ decision, id }: Action) => decision === "remove_sender"
      ? api.delete(`${base}/senders/${encodeURIComponent(id)}`)
      : decision === "add_sender" ? api.put(`${base}/senders/${encodeURIComponent(id)}`, {})
      : api.post(`${base}/${encodeURIComponent(id)}`, { decision }),
    onError: () => cache.invalidateQueries({ queryKey: ["share-review", drive] }),
    onSuccess: async (_, { decision }) => {
      notify.success(resultMessage[decision]);
      if (decision === "add_sender") onAdded?.();
      await Promise.all(["share-review", "files", "silicon-shared", "inbox"].map(key => cache.invalidateQueries({ queryKey: [key] })));
    },
  });
  // A menu closes on its choice, so it cannot be disabled while one is running; a second choice waits.
  const decide = (decision: Action["decision"], id: string, then?: () => void) => { if (!action.isPending) action.mutate({ decision, id }, { onSuccess: then }); };
  const offers = query.data?.pages.flatMap(page => page.items) ?? [];
  const allowed = query.data?.pages[0]?.allowed_senders ?? [];
  return { query, action, decide, offers, allowed };
}

/** The shares that wait, at the top of Shared with me. Nothing at all when none do. */
export function WaitingShares({ drive, silicon, quiet }: { drive: string; silicon?: Drive; /** The page already says something didn’t load. */ quiet?: boolean }) {
  const { query, action, decide, offers } = useShareReview(drive);
  if (query.error && !offers.length) return quiet ? null : <LoadNote error={query.error} what="new shares" retry={query.refetch} />;
  if (!offers.length) return null;
  return <div className={styles.waiting}>
    {action.error ? <ErrorAlert error={action.error} /> : null}
    <Section id="pending-shares" title="Waiting for review" count={offers.length} description={<>From people new to {silicon ? siliconName(silicon) : "you"}. <Link href={`${briefcaseHref("/settings", silicon)}#sharing`}>Change this in Settings</Link></>}>
      {offers.map(offer => <OfferRow key={offer.id} offer={offer} busy={action.isPending} decide={decide} />)}
      {query.hasNextPage ? <Row lead={null} title={<Button size="sm" variant="ghost" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>Show More</Button>} /> : null}
    </Section>
  </div>;
}

/** Settings, Sharing: whether new people wait, and when they do, who no longer has to. */
export function SharingSettings({ account }: { account: Drive }) {
  const drive = account.owner.uuid, silicon = account.relation === "custodial" ? siliconName(account) : null;
  const { rule, save, reviews } = useIncomingShares(drive);
  const [sender, setSender] = useState<Person | null>(null);
  const [draft, setDraft] = useState("");
  const { query, action, decide, allowed } = useShareReview(drive, () => { setSender(null); setDraft(""); });
  const failed = save.error ?? action.error;
  return <>
    {rule.error && reviews === undefined ? <Section id="sharing" title="Sharing" fill><LoadNote row error={rule.error} what="your sharing settings" retry={rule.refetch} /></Section> : null}
    {reviews && query.error ? <LoadNote error={query.error} what="who can always share" retry={query.refetch} /> : null}
    {failed ? <ErrorAlert error={failed} /> : null}
    {rule.isPending ? <SectionSkeleton rows={1} title fill label="Loading sharing" /> : null}
    {reviews === undefined ? null : <Section id="sharing" title="Sharing" fill>
      <Row wrap lead={<SettingIcon icon={Inbox} />} title={<span id="review-label">Review shares from new people</span>}
        detail={<span id="review-detail">{reviews
          ? silicon ? `New people’s files wait in Shared with ${silicon} for a yes.` : "New people’s files wait in Shared with me until you say yes."
          : silicon ? `Off. Anyone can share files with ${silicon}.` : "Off. Anyone can share files with you."}</span>}>
        <Switch aria-labelledby="review-label" aria-describedby="review-detail" checked={reviews} disabled={save.isPending} onCheckedChange={value => save.mutate(!value)} />
      </Row>
    </Section>}
    {reviews && query.data ? <Section id="allowed-senders" title="Always allowed" count={allowed.length} fill>
      {allowed.map(sender => <SenderRow key={sender.uuid} sender={sender} remove={() => decide("remove_sender", sender.uuid)} />)}
      <li className={styles.addSender}><form aria-label="Always allow someone" onSubmit={event => { event.preventDefault(); if (sender) decide("add_sender", sender.uuid); }}>
        <RecipientPicker brief value={sender} onChange={setSender} text={draft} onText={setDraft} disabled={action.isPending} />
        {sender ? <Button type="submit" size="sm" loading={action.isPending}>Allow</Button> : null}
      </form></li>
    </Section> : null}
  </>;
}
