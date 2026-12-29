"use client";

/** Everything about a file or folder on one page, in the order people ask: who can open it, what it is, its earlier
 *  versions and what happened to it. The panel beside the files and the lightbox show the same. */
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Building2, Globe, UsersRound } from "lucide-react";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { activityWords } from "@/lib/briefcase/activity";
import { systemFolder } from "@/lib/briefcase/directory";
import type { FilePerson } from "@/lib/briefcase/file-identity";
import { clearName, saidDate } from "@/lib/briefcase/file-names";
import { accessLabel, date, entryUrl, size, type Account, type Activity, type Entry, type Grant, type Version } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import { useSessionView } from "@/lib/client/session";
import { useAdders } from "./added-by";
import { useEntryName, usePlaces } from "./apps";
import { useAct, useActivity, useGrants, useLinkAccess, useVersions } from "./entry-queries";
import { PersonAvatar, usePerson } from "./person-label";
import styles from "./file-facts.module.css";

/** An entry's name as the list says it: an app folder's own name, and a file's without the code an app put before it. */
export function useShownName(entry: Entry) {
  const own = useEntryName(entry);
  return entry.type === "file" ? clearName(own) : own;
}

/** What the page a file was opened from knows about it. */
export type FileContext = {
  /** Whose Briefcase it is in. */
  owner?: Account;
  /** On Shared, the owner and who sent it. */
  people?: FilePerson[];
  /** What the top of the drive is called, and where a folder in it opens; without `href` the place is only said. */
  place: string;
  href?: string;
};

function Part({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className={styles.part}><div className={styles.partHead}><h3>{title}</h3>{action}</div>{children}</section>;
}

/** The first three, and the rest when asked for. */
function useFew<T>(items: T[], more = false): [T[], ReactNode] {
  const [all, setAll] = useState(false);
  return [all ? items : items.slice(0, 3), items.length > 3 || more ? <Button variant="ghost" size="xs" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</Button> : null];
}

/** What a share lets someone do, in few words. */
export const may = (access: string[]) => accessLabel(access).replace(" and download", "");

export function Person({ lead, name, note, title, children }: { lead?: ReactNode; name: string; note?: string; title?: string; children?: ReactNode }) {
  return <li className={styles.person}>{lead}<span className={styles.who} title={name}>{name}</span>{note ? <span className={styles.quiet} title={title}>{note}</span> : null}{children}</li>;
}

/** `children` gets the name and what it may do, and says the second itself: a control in the note's place. */
export function GrantLine({ grant, now, children }: { grant: Grant; now: Date; children?: (name: string, note: string) => ReactNode }) {
  const { type, id, public_id, name } = grant.principal;
  const account = type === "carbon" || type === "silicon";
  const person = usePerson({ uuid: id, id: public_id || id, kind: type === "silicon" ? "silicon" : "carbon" }, account);
  const who = account ? person.display_name?.trim() || person.id : name || public_id || id;
  const note = grant.pending_review ? "Awaiting review" : `${may(grant.access)}${grant.expires_at ? ` until ${saidDate(grant.expires_at, now)}` : ""}`;
  return <Person lead={account ? <PersonAvatar person={person} size="xs" /> : <span className={styles.mark}>{type === "team" ? <UsersRound size={12} strokeWidth={2} aria-hidden="true" /> : <Building2 size={12} strokeWidth={2} aria-hidden="true" />}</span>} name={who} note={children ? undefined : note} title={grant.expires_at ? date(grant.expires_at) : undefined}>{children?.(who, note)}</Person>;
}

/** The list starts with whose file it is, then you when it is not yours, so it always says something. */
export function Holders({ entry, owner }: { entry: Entry; owner?: Account }) {
  const { account } = useSessionView();
  const yours = account?.uuid === entry.org_id;
  const person = usePerson(yours && account ? account : { uuid: entry.org_id, kind: "carbon", ...owner, id: owner?.id ?? entry.org_id }, !yours);
  const access = entry.effective_access;
  return <>
    <Person lead={<PersonAvatar person={person} size="xs" />} name={yours ? "You" : person.display_name?.trim() || owner?.id || "Unknown account"} note="Owner" />
    {!yours && account ? <Person lead={<PersonAvatar person={account} size="xs" />} name="You" note={entry.visibility === "traversal" ? "Shared items only" : access.includes("manage_permissions") ? "Can manage" : may(access)} /> : null}
  </>;
}

export const LinkMark = () => <span className={styles.mark}><Globe size={12} strokeWidth={2} aria-hidden="true" /></span>;

function Access({ entry, owner, now, onManage }: { entry: Entry; owner?: Account; now: Date; onManage: () => void }) {
  const link = useLinkAccess(entry);
  const manage = !!link.data?.can_manage;
  const shares = useGrants(entry, manage);
  const grants = shares.data?.pages.flatMap(page => page.items) ?? [];
  return (
    <Part title="Who has access" action={manage ? <Button variant="ghost" size="xs" onClick={onManage}>Manage</Button> : undefined}>
      <ul className={styles.list}>
        <Holders entry={entry} owner={owner} />
        {grants.map(grant => <GrantLine key={grant.id} grant={grant} now={now} />)}
        {link.data?.effective ? <Person lead={<LinkMark />} name="Anyone with the link" note="Can view" /> : null}
      </ul>
      {link.isPending || (manage && shares.isPending) ? <p className={styles.quiet}>Checking who else…</p>
        : link.error || shares.error ? <p className={styles.quiet}>We can’t show who else has access right now.</p>
        : shares.hasNextPage ? <p className={styles.quiet}>Open Manage to see everyone.</p> : null}
    </Part>
  );
}

function Sender({ account }: { account: Account }) {
  const person = usePerson({ ...account, id: account.id ?? account.uuid });
  return <>{person.display_name?.trim() || person.id}</>;
}

function Details({ entry, context, onLeave }: { entry: Entry; context: FileContext; onLeave?: () => void }) {
  const adder = useAdders([entry])(entry)?.name;
  const place = usePlaces([entry.path])(entry.path).slice(0, -1).join(" / ") || context.place;
  const senders = context.people?.filter(person => person.role !== "Drive owner") ?? [];
  const facts: [string, ReactNode][] = [
    ["Location", context.href ? <Link key="place" href={context.href} className={styles.place} onClick={onLeave}>{place}</Link> : place],
    ["Shared by", senders.length ? senders.map(({ account }, index) => <span key={account.uuid}>{index ? ", " : ""}<Sender account={account} /></span>) : null],
    ["Added", entry.created_at ? `${date(entry.created_at)}${adder ? ` by ${adder === "You" ? "you" : adder}` : ""}` : null],
    ["Modified", entry.updated_at && entry.updated_at !== entry.created_at ? date(entry.updated_at) : null],
    ["Deleted", entry.deleted_at ? date(entry.deleted_at) : null],
    ["Stored as", entry.type === "file" && clearName(entry.name) !== entry.name ? <span key="stored" className={styles.stored} title={entry.name}>{entry.name}</span> : null],
  ];
  return <Part title="Details"><dl className={styles.pairs}>{facts.map(([label, value]) => value ? <div key={label}><dt>{label}</dt><dd>{value}</dd></div> : null)}</dl></Part>;
}

function VersionLine({ version, current, now, restore }: { version: Version; current: boolean; now: Date; restore?: () => void }) {
  return (
    <li className={styles.version}>
      <span className={styles.who}><time dateTime={version.created_at} title={date(version.created_at)}>{saidDate(version.created_at, now)}</time> <span className={styles.quiet}>{size(version.size)}</span></span>
      {current ? <span className={styles.quiet}>Current</span> : restore ? <Button variant="ghost" size="xs" aria-label={`Restore version from ${date(version.created_at)}`} onClick={restore}>Restore</Button> : null}
    </li>
  );
}

/** Only for a file that has an earlier version to go back to. */
function Versions({ entry, now }: { entry: Entry; now: Date }) {
  const versions = useVersions(entry, entry.type === "file");
  const { act, busy, failure, clear } = useAct(entry.id);
  const items = versions.data?.pages.flatMap(page => page.items) ?? [];
  const [shown, toggle] = useFew(items);
  if (versions.error) return <Part title="Versions"><p className={styles.quiet}>We can’t show older versions right now.</p></Part>;
  if (items.length < 2) return null;
  return (
    <Part title="Versions" action={toggle}>
      {failure ? <Alert tone="danger" title="Couldn’t bring back this version" onDismiss={clear}>{failure}</Alert> : null}
      <ul className={styles.list}>{shown.map(version => <VersionLine key={version.id} version={version} current={version === items[0]} now={now}
        restore={entry.effective_access.includes("update") && !busy ? () => void act(() => api.post(entryUrl(entry.id, `/versions/${version.id}/restore`), {}), "Version restored") : undefined} />)}</ul>
      {shown.length === items.length && versions.hasNextPage ? <Button variant="secondary" size="sm" loading={versions.isFetchingNextPage} onClick={() => void versions.fetchNextPage()}>More versions</Button> : null}
    </Part>
  );
}

function EventLine({ event, now }: { event: Activity; now: Date }) {
  const { account } = useSessionView();
  const id = event.actor?.id ?? "", you = !!id && (id === account?.uuid || id === account?.id);
  const person = usePerson({ uuid: id, id, kind: "carbon" }, !!id && !you);
  return <li className={styles.event}><span>{you ? "You" : person.display_name?.trim() || person.id || "Someone"} {activityWords(event.action || event.event || event.kind)}</span><time className={styles.quiet} dateTime={event.occurred_at} title={date(event.occurred_at)}>{saidDate(event.occurred_at, now)}</time></li>;
}

function History({ entry, now }: { entry: Entry; now: Date }) {
  const activity = useActivity(entry, true);
  // Looking at a file's details is recorded too. It is not news.
  const events = (activity.data?.items ?? []).filter(event => !event.action?.includes("metadata_read"));
  const [shown, toggle] = useFew(events);
  return (
    <Part title="History" action={toggle}>
      {events.length ? <ul className={styles.list}>{shown.map((event, index) => <EventLine key={event.id || index} event={event} now={now} />)}</ul>
        : <p className={styles.quiet}>{activity.isPending ? "Loading…" : activity.error ? "We can’t show the history right now." : "Nothing yet."}</p>}
    </Part>
  );
}

function Expiry({ entry }: { entry: Entry }) {
  const { act, busy, failure } = useAct(entry.id);
  return (
    <Alert tone="warning" title={`Deletes ${date(entry.self_destruct_at)}`}>
      {failure || "It won’t go to the bin. You can’t bring it back."}
      <span className={styles.keep}><Button variant="secondary" size="sm" loading={busy} onClick={() => void act(() => api.delete(entryUrl(entry.id, "/self-destruct")), "File kept permanently")}>Keep this file</Button></span>
    </Alert>
  );
}

/** `onLeave` runs when its location link is followed. */
export function FileFacts({ entry, context, onManage, onLeave }: { entry: Entry; context: FileContext; onManage: () => void; onLeave?: () => void }) {
  const [now] = useState(() => new Date());
  if (entry.deleted_at) return <div className={styles.facts}><Details entry={entry} context={context} /></div>;
  return (
    <div className={styles.facts}>
      {entry.self_destruct_at ? <Expiry entry={entry} /> : null}
      {systemFolder(entry) ? null : <Access entry={entry} owner={context.owner} now={now} onManage={onManage} />}
      <Details entry={entry} context={context} onLeave={onLeave} />
      <Versions entry={entry} now={now} />
      <History entry={entry} now={now} />
    </div>
  );
}
