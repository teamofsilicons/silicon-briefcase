"use client";

/**
 * Notifications: the bell in the top bar and the popover it opens. The bell and its number are one button, blue while
 * something is unread. Opening it is reading it, so the number goes, while what was new stays above Earlier until it closes.
 * Each row is two lines: the file, then who and when, with their face at the start and the kind of file on its corner.
 * Shares from someone new come first, with their answers. A file opens unless access to it was taken away.
 */
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Bell } from "lucide-react";
import { Bell as RingingBell } from "kubai-icons-react/line";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { SectionSkeleton, Tile } from "@/components/foundation/page/rows";
import { ErrorAlert } from "@/components/foundation/feedback/error-alert";
import { LoadNote } from "@/components/foundation/feedback/load-failed";
import { api } from "@/lib/client/api";
import { useSessionView } from "@/lib/client/session";
import { briefcaseHref, siliconName } from "@/lib/briefcase/directory";
import { clearName } from "@/lib/briefcase/file-names";
import { withProfile } from "@/lib/briefcase/people";
import { type Drive, type Notification, date } from "@/lib/briefcase/types";
import { AppLogo, useApps } from "./apps";
import mailbox from "./art/mailbox.webp";
import { useAccounts, usePeople } from "./people-query";
import { FileIcon } from "./file-kind";
import { shownName } from "./person-label";
import { useSender, useShareReview, type Offer } from "./share-review";
import { SiliconError, siliconPath } from "./silicon-pages";
import styles from "./inbox.module.css";

/** How long ago, in a word or two: minutes and hours today, then the day, then the date. */
function ago(value: string) {
  const then = new Date(value), today = new Date();
  const midnight = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round((midnight(today) - midnight(then)) / 86_400_000), minutes = Math.floor((today.getTime() - then.getTime()) / 60_000);
  if (days <= 0) return minutes < 1 ? "Now" : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
  if (days === 1) return "Yesterday";
  return then.toLocaleDateString(undefined, days < 7 ? { weekday: "long" } : { day: "numeric", month: "short", year: then.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/** What someone did, after their name. Sharing goes without saying: it is what nearly all of these are. */
function deed(kind: string, whose?: string) {
  const theirs = whose ? `${whose}’s` : "your";
  switch (kind) {
    case "access_granted": return "";
    case "access_revoked": return ` removed ${theirs} access`;
    case "access_requested": return " asked for access";
    case "access_request_decided": return ` answered ${theirs} request`;
    default: return " updated it";
  }
}

type News = { key: string; first: Notification; items: Notification[]; fresh: boolean };
/** One person doing one thing on one day is one entry, new or not, with each file once: the service says it again whenever
 *  what someone may do to a file changes. */
function grouped(items: Notification[], isNew: (item: Notification) => boolean): News[] {
  const groups = new Map<string, News>(), seen = new Set<string>();
  for (const item of items) {
    const same = `${item.actor?.id ?? ""} ${item.kind} ${new Date(item.created_at).toDateString()}`, file = `${same} ${item.subject?.entry_id ?? item.id}`;
    if (seen.has(file)) continue;
    seen.add(file);
    const fresh = isNew(item), key = `${same} ${fresh}`;
    const group = groups.get(key) ?? { key, first: item, items: [], fresh };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()];
}
const nameOf = (item: Notification) => item.subject ? clearName(item.subject.name) : "A file";

/** Who did each thing, by a saved contact's name first. `pending` while someone is still being looked up. */
function useActors(items: Notification[]) {
  const people = usePeople();
  const of = (application: boolean) => items.map(item => (item.actor?.type === "application") === application ? item.actor?.id : null);
  const accounts = useAccounts(of(false));
  const app = useApps(of(true));
  return {
    pending: people.isLoading || [...accounts.values()].some(account => account.isLoading),
    actor: ({ actor }: Notification) => {
      if (!actor) return { name: "Briefcase", photo: <Tile><Bell size={16} strokeWidth={2} /></Tile> };
      if (actor.type === "application") return { name: app(actor.id).name, photo: <AppLogo app={app(actor.id)} /> };
      const person = withProfile(people.data?.items.find(known => known.uuid === actor.id), accounts.get(actor.id)?.data);
      const name = shownName(person);
      return { name, id: person?.id ?? undefined, photo: <Avatar name={name} src={person?.pfp_url ?? undefined} size="md" aria-hidden="true" /> };
    },
  };
}

type InboxPage = { items: Notification[]; unread_count: number };
const inboxKey = (silicon?: Drive) => ["inbox", silicon?.owner.uuid ?? ""];
/** The newest 20, all the service sends, with how many are unread. With `silicon`, that Silicon's. */
const useInbox = (silicon?: Drive) => useQuery({
  queryKey: inboxKey(silicon), refetchInterval: 60_000, retry: silicon ? false : undefined,
  queryFn: () => api.get<InboxPage>(silicon ? siliconPath(silicon, "notifications") : "/v1/notifications"),
});

/** The address that opens the bell: links to the old Notifications page end up here. */
const OPENS_BELL = "#notifications";
/** Opens the bell in the bar that shows: there is one for phones and one from 900px. */
export function openNotifications() {
  const bell = [...document.querySelectorAll<HTMLElement>("[data-bell]")].find(button => button.getClientRects().length);
  document.getElementById(bell?.getAttribute("popovertarget") ?? "")?.showPopover();
}

/** True for a moment when the number goes up, never for what was already waiting when the page opened. */
function useRinging(unread: number, loaded: boolean) {
  const before = useRef<number | null>(null);
  const [ringing, setRinging] = useState(false);
  useEffect(() => {
    if (!loaded) return;
    const more = before.current !== null && unread > before.current;
    before.current = unread;
    if (!more) return;
    // A beat first, so the bell has filled before it moves.
    const start = window.setTimeout(() => setRinging(true), 80), stop = window.setTimeout(() => setRinging(false), 1200);
    return () => { window.clearTimeout(start); window.clearTimeout(stop); setRinging(false); };
  }, [unread, loaded]);
  return ringing;
}

const NOTHING: ReadonlySet<string> = new Set();
export function NotificationsBell({ silicon }: { silicon?: Drive }) {
  const id = `inbox${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** What was unread when the bell was opened, which stays above Earlier until it closes. */
  const [fresh, setFresh] = useState(NOTHING);
  const cache = useQueryClient();
  const still = useReducedMotion();
  const inbox = useInbox(silicon);
  const unread = inbox.isError ? 0 : inbox.data?.unread_count ?? 0;
  const ringing = useRinging(unread, inbox.isSuccess);
  /** Reads what is there now, then marks it read. A Silicon's stays unread, so it still finds its own work. */
  const look = async () => {
    const { data } = await inbox.refetch();
    if (silicon || !data?.unread_count) return;
    setFresh(before => new Set([...before, ...data.items.filter(item => !item.read).map(item => item.id)]));
    // If this fails the number simply stays, and the next opening tries again.
    try { await api.post("/v1/notifications/read", {}); } catch { return; }
    await cache.cancelQueries({ queryKey: inboxKey() });
    cache.setQueryData<InboxPage>(inboxKey(), now => now && { items: now.items.map(item => ({ ...item, read: true })), unread_count: 0 });
  };
  useEffect(() => {
    if (window.location.hash !== OPENS_BELL) return;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    openNotifications();
  }, []);
  return <>
    <Button className={styles.bell} data-news={unread ? "" : undefined} variant="ghost" size="sm" data-bell="" popoverTarget={id} aria-haspopup="dialog" aria-expanded={open} title="Notifications"
      aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} style={{ anchorName: `--${id}` } as CSSProperties}>
      <RingingBell size={20} variant={unread ? "fill" : "outline"} trigger="auto" hover={ringing && !open} />
      <span className={styles.count} data-open={unread ? "" : undefined} aria-hidden="true"><span>{unread ? <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={unread} initial={still ? false : { y: 8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={still ? { opacity: 0 } : { y: -8, opacity: 0 }} transition={{ duration: still ? 0 : 0.2 }}>{unread > 9 ? "9+" : unread}</motion.span>
      </AnimatePresence> : null}</span></span>
    </Button>
    <div ref={panel} id={id} popover="auto" role="dialog" aria-label="Notifications" className={styles.panel} style={{ positionAnchor: `--${id}` } as CSSProperties}
      onClickCapture={event => { if ((event.target as Element).closest("a")) panel.current?.hidePopover(); }}
      onBeforeToggle={event => { setOpen(event.newState === "open"); if (event.newState === "open") void look(); else setFresh(NOTHING); }}>
      {open ? <Inbox silicon={silicon} fresh={fresh} look={() => void look()} /> : null}
    </div>
  </>;
}

/** Who did it, with the kind of file on their corner. */
const Face = ({ photo, file }: { photo: ReactNode; file: { type?: "file" | "folder"; name: string } }) =>
  <span className={styles.face}>{photo}<span className={styles.badge}><FileIcon size="quiet" entry={{ type: file.type ?? "file", name: file.name, content_type: null }} /></span></span>;

/** A row that opens its one file or unfolds its several. Access that was taken away leaves nothing to open. */
function NewsRow({ news: { first, items }, href, children }: { news: News; href: (item: Notification) => string | null; children: ReactNode }) {
  const [unfolded, setUnfolded] = useState(false);
  const id = useId();
  if (items.length < 2) {
    const to = href(first);
    return <li>{to ? <Link className={styles.row} href={to}>{children}</Link> : <div className={styles.row}>{children}</div>}</li>;
  }
  return <li>
    <button type="button" className={styles.row} aria-expanded={unfolded} aria-controls={id} onClick={() => setUnfolded(was => !was)}>{children}</button>
    <div id={id} className={styles.fold} data-open={unfolded ? "" : undefined} inert={!unfolded}><ul>
      {items.map(item => {
        const to = href(item), name = nameOf(item);
        const words = <><FileIcon size="quiet" entry={{ type: item.subject?.type ?? "file", name: item.subject?.name ?? "", content_type: null }} /><span className={styles.file} title={name}>{name}</span></>;
        return <li key={item.id}>{to ? <Link className={styles.line} href={to}>{words}</Link> : <span className={styles.line}>{words}</span>}</li>;
      })}
    </ul></div>
  </li>;
}

/** Someone new who wants to share: the one thing here that waits for an answer. */
function AskRow({ offer, busy, answer }: { offer: Offer; busy: boolean; answer: (decision: "accept" | "dismiss") => void }) {
  const { person, name } = useSender(offer.sender);
  const file = clearName(offer.name);
  return <li><div className={styles.row} data-ask="">
    <Face photo={<Avatar name={name} src={person.pfp_url ?? person.fallback_pfp_url ?? undefined} size="md" aria-hidden="true" />} file={offer} />
    <span className={styles.words}>
      <span className={styles.file} title={file}>{file}</span>
      <span className={styles.under}>{name} ({person.id}) wants to share this</span>
      <span className={styles.answers}>
        <Button size="sm" disabled={busy} aria-label={`Accept ${file}`} onClick={() => answer("accept")}>Accept</Button>
        <Button size="sm" variant="ghost" disabled={busy} aria-label={`Dismiss ${file}`} onClick={() => answer("dismiss")}>Dismiss</Button>
      </span>
    </span>
  </div></li>;
}

/** What the bell opens. A Silicon's are only read, so it still finds its own unread work. `look` reads what an answer added. */
function Inbox({ silicon, fresh, look }: { silicon?: Drive; fresh: ReadonlySet<string>; look: () => void }) {
  const inbox = useInbox(silicon);
  const session = useSessionView();
  const { offers, action, decide } = useShareReview(silicon?.owner.uuid ?? session.account?.uuid ?? "");
  const { actor, pending } = useActors(inbox.data?.items ?? []);
  const whose = silicon ? siliconName(silicon) : undefined;
  /** What others shared with a Silicon may not be yours to open; its Shared page says which. */
  const href = ({ kind, subject }: Notification) => !subject || kind === "access_revoked" ? null
    : silicon && !subject.permanent_url.startsWith(`${silicon.permanent_url}/`) ? briefcaseHref("/shared", silicon) : `/files?entry=${encodeURIComponent(subject.entry_id)}`;
  const news = grouped(inbox.data?.items ?? [], item => !item.read || fresh.has(item.id));
  const latest = news.filter(one => one.fresh), rest = news.filter(one => !one.fresh);
  const row = (one: News) => {
    const { name, id, photo } = actor(one.first), more = one.items.length - 1;
    return <NewsRow key={one.key} news={one} href={href}>
      <Face photo={photo} file={one.first.subject ?? { name: "" }} />
      <span className={styles.words}>
        <span className={styles.headline}><span className={styles.file} title={nameOf(one.first)}>{nameOf(one.first)}</span>{more ? <span className={styles.more}>{` and ${more} more`}</span> : null}</span>
        <span className={styles.under}><span title={id}>{name}</span>{deed(one.first.kind, whose)} · <time dateTime={one.first.created_at} title={date(one.first.created_at)}>{ago(one.first.created_at)}</time></span>
      </span>
    </NewsRow>;
  };
  return <>
    <h2 className={styles.title}>{whose ? `${whose}’s notifications` : "Notifications"}</h2>
    <div className={styles.scroll}>
      {whose && inbox.data?.unread_count ? <p className={styles.note}>{whose} will still see these as unread.</p> : null}
      {inbox.error ? silicon && inbox.error.status === 404 ? <SiliconError drive={silicon} what="notifications" error={inbox.error} retry={inbox.refetch} />
        : <LoadNote error={inbox.error} what="notifications" retry={inbox.refetch} /> : null}
      {action.error ? <ErrorAlert error={action.error} /> : null}
      {inbox.isPending || pending ? <SectionSkeleton rows={3} label="Loading notifications" /> : <>
        {offers.length || latest.length ? <section className={styles.new} aria-label="New"><ul>
          {offers.map(offer => <AskRow key={offer.id} offer={offer} busy={action.isPending} answer={decision => decide(decision, offer.id, look)} />)}
          {latest.map(row)}
        </ul></section> : null}
        {/* With nothing new above it, the list needs no name. */}
        {rest.length ? <section aria-label="Earlier">{offers.length || latest.length ? <h3 className={styles.earlier}>Earlier</h3> : null}<ul>{rest.map(row)}</ul></section> : null}
        {inbox.data && !news.length && !offers.length ? <div className={styles.none}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a small local picture */}
          <img src={mailbox.src} width={96} height={Math.round(96 * mailbox.height / mailbox.width)} alt="" />
          You’ll see it here when someone shares with {whose ?? "you"} or changes {whose ? "its" : "your"} access.
        </div> : null}
      </>}
    </div>
  </>;
}
