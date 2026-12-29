"use client";

/** Opening a file: the panel there was, against a pair that work together. A lightbox shows the file; a panel beside the list
 *  has its facts. Files, previews and facts are real; Share and the three-dot menu are only drawn. */
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Globe, Info, Maximize2, UserPlus, X } from "lucide-react";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { ButtonLink } from "@teamofsilicons/silicon-ui/button-link";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { useAdders } from "@/components/briefcase/added-by";
import { useEntryName, usePlaces } from "@/components/briefcase/apps";
import { DirectoryView } from "@/components/briefcase/directory-view";
import { EntryMenu } from "@/components/briefcase/entry-actions";
import { FileIcon, kindOf } from "@/components/briefcase/file-kind";
import files from "@/components/briefcase/files.module.css";
import { PersonAvatar, usePerson } from "@/components/briefcase/person-label";
import { Preview } from "@/components/briefcase/preview";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { activityWords } from "@/lib/briefcase/activity";
import { directoryGroups, folderHref, systemFolder } from "@/lib/briefcase/directory";
import { clearName, saidDate } from "@/lib/briefcase/file-names";
import { accessLabel, contentUrl, date, entryUrl, size, type Activity, type Entry, type EntryPage, type Grant, type LinkAccess } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import { useSessionView } from "@/lib/client/session";
import { EntryDetail } from "./old-panel";
import styles from "./details.module.css";

const VERSIONS = [{ value: "now", label: "Panel before" }, { value: "pair", label: "New panel + lightbox" }];
const BACKS = [{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }];
const nothing = () => {};
const icon = { size: 16, strokeWidth: 2, "aria-hidden": true } as const;

const useShownName = (entry: Entry) => { const own = useEntryName(entry); return entry.type === "file" ? clearName(own) : own; };

function Part({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className={styles.part}><div className={styles.partHead}><h3>{title}</h3>{action}</div>{children}</section>;
}

function GrantLine({ grant }: { grant: Grant }) {
  const account = grant.principal.type === "carbon" || grant.principal.type === "silicon";
  const person = usePerson({ uuid: grant.principal.id, id: grant.principal.public_id || grant.principal.id, kind: grant.principal.type === "silicon" ? "silicon" : "carbon" }, account);
  const name = account ? person.display_name?.trim() || person.id : grant.principal.name || grant.principal.public_id || grant.principal.id;
  return <li className={styles.person}>{account ? <PersonAvatar person={person} /> : null}<span className={styles.who}>{name}</span><span className={styles.quiet}>{grant.pending_review ? "Awaiting review" : accessLabel(grant.access).replace(" and download", "")}</span></li>;
}

/** The list starts with whose file it is, so it always says something. */
function Owner({ entry }: { entry: Entry }) {
  const { account } = useSessionView();
  const you = account?.uuid === entry.org_id;
  const person = usePerson({ uuid: entry.org_id, id: entry.org_id, kind: "carbon" }, !you);
  return <li className={styles.person}><PersonAvatar person={you ? { ...account } : person} /><span className={styles.who}>{you ? "You" : person.display_name?.trim() || "Owner"}</span><span className={styles.quiet}>Owner</span></li>;
}

function Event({ event, now }: { event: Activity; now: Date }) {
  const { account } = useSessionView();
  const id = event.actor?.id ?? "", you = !!id && (id === account?.uuid || id === account?.id);
  const person = usePerson({ uuid: id, id, kind: "carbon" }, !!id && !you);
  return <li className={styles.event}><span>{you ? "You" : person.display_name?.trim() || person.id || "Someone"} {activityWords(event.action)}</span><time className={styles.quiet} dateTime={event.occurred_at} title={date(event.occurred_at)}>{saidDate(event.occurred_at, now)}</time></li>;
}

/** Everything about a file on one page, in the order people ask: who can see it, what it is, what happened to it. */
function FileFacts({ entry }: { entry: Entry }) {
  const [now] = useState(() => new Date());
  const [all, setAll] = useState(false);
  const endpoint = entryUrl(entry.id);
  const link = useQuery({ queryKey: ["link", entry.id], queryFn: () => api.get<LinkAccess>(`${endpoint}/link-access`) });
  const grants = useQuery({ queryKey: ["playground-grants", entry.id], queryFn: () => api.get<{ items: Grant[] }>(`${endpoint}/invitations`), enabled: !!link.data?.can_manage });
  const activity = useQuery({ queryKey: ["activity", entry.id], queryFn: () => api.get<{ items: Activity[] }>(`${endpoint}/activity`) });
  const adder = useAdders([entry])(entry)?.name;
  const by = adder ? ` by ${adder === "You" ? "you" : adder}` : "";
  const named = usePlaces([entry.path]);
  // Looking at a file's details is recorded too. It is not news.
  const events = (activity.data?.items ?? []).filter(event => !event.action?.includes("metadata_read"));
  const people = grants.data?.items ?? [];
  const place = named(entry.path).slice(0, -1).join(" / ") || "My files";
  const facts: [string, ReactNode][] = [
    ["Location", <Link key="place" href={folderHref(entry, undefined)} className={styles.place}>{place}</Link>],
    ["Added", `${date(entry.created_at)}${by}`],
    ["Modified", entry.updated_at !== entry.created_at ? date(entry.updated_at) : null],
    ["Stored as", clearName(entry.name) !== entry.name ? <span key="stored" className={styles.stored} title={entry.name}>{entry.name}</span> : null],
  ];
  return (
    <div className={styles.facts}>
      <Part title="Who has access" action={link.data?.can_manage ? <Button variant="ghost" size="xs" onClick={nothing}>Manage</Button> : undefined}>
        {link.isPending || (link.data?.can_manage && grants.isPending) ? <p className={styles.quiet}>Checking…</p> : link.error || grants.error ? <p className={styles.quiet}>Access could not be loaded.</p> : <>
          <ul className={styles.list}>
            <Owner entry={entry} />
            {people.map(grant => <GrantLine key={grant.id} grant={grant} />)}
            {link.data?.effective ? <li className={styles.person}><span className={styles.globe}><Globe {...icon} /></span><span className={styles.who}>Anyone with the link</span><span className={styles.quiet}>Can view</span></li> : null}
          </ul>
        </>}
      </Part>
      <Part title="Details">
        <dl className={styles.pairs}>{facts.map(([label, value]) => value ? <div key={label}><dt>{label}</dt><dd>{value}</dd></div> : null)}</dl>
      </Part>
      <Part title="History" action={events.length > 3 ? <Button variant="ghost" size="xs" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</Button> : undefined}>
        {events.length ? <ul className={styles.list}>{(all ? events : events.slice(0, 3)).map((event, index) => <Event key={event.id ?? index} event={event} now={now} />)}</ul>
          : <p className={styles.quiet}>{activity.isPending ? "Loading…" : activity.error ? "History could not be loaded." : "Nothing yet."}</p>}
      </Part>
    </div>
  );
}

function Panel({ entry, onClose, onView }: { entry: Entry; onClose: () => void; onView: () => void }) {
  const name = useShownName(entry);
  return (
    <aside className={styles.panel} role="dialog" aria-modal="false" aria-label={`Details of ${name}`}>
      <header className={styles.panelHead}><h2>Details</h2><div className={styles.tools}><EntryMenu entry={entry} onAction={nothing} /><Button variant="ghost" size="sm" aria-label="Close details" title="Close" onClick={onClose}><X {...icon} /></Button></div></header>
      <div className={styles.scroll}>
        <div className={styles.lead}>
          <div className={styles.small}>
            <div className={styles.picture} inert><Preview entry={entry} fill /></div>
            <button type="button" className={styles.enlarge} aria-label={`Open ${name}`} onClick={onView}><span><Maximize2 {...icon} /></span></button>
          </div>
          <div><h3 className={styles.fileName}>{name}</h3><p className={styles.quiet}>{kindOf(entry).label} · {size(entry.size)}</p></div>
          <div className={styles.actions}>
            <Button variant="secondary" size="sm" onClick={nothing}><UserPlus {...icon} />Share</Button>
            <ButtonLink href={contentUrl(entry.id, true)} variant="secondary" size="sm"><Download {...icon} />Download</ButtonLink>
          </div>
        </div>
        <FileFacts entry={entry} />
      </div>
    </aside>
  );
}

/** The file over everything, as large as the window lets it be. The list waits behind it, just as it was left. */
function Lightbox({ entry, index, count, back, step, onClose }: { entry: Entry; index: number; count: number; back: string; step: (by: number) => void; onClose: () => void }) {
  const name = useShownName(entry);
  const [info, setInfo] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement);
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || (event.target instanceof HTMLElement && event.target.closest("video, audio, [role='menu']"))) return;
    if (event.key === "ArrowLeft") step(-1); else if (event.key === "ArrowRight") step(1);
  };
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.scrim} data-back={back} />
        <Dialog.Content ref={frame} className={styles.lightbox} data-back={back} aria-describedby={undefined} tabIndex={-1} onKeyDown={onKey}
          onOpenAutoFocus={event => { event.preventDefault(); frame.current?.focus({ preventScroll: true }); }}
          onCloseAutoFocus={event => { event.preventDefault(); if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }); }}>
          <header className={styles.bar}>
            <FileIcon entry={entry} size="quiet" />
            <Dialog.Title className={styles.barName} title={entry.name}>{name}</Dialog.Title>
            <span className={styles.meta} aria-live="polite">{count > 1 ? `${index + 1} of ${count}` : ""}</span>
            <div className={styles.tools}>
              <span className={styles.wideTools}><Button variant="ghost" size="sm" onClick={nothing} aria-label="Share" title="Share"><UserPlus {...icon} /></Button>
              <ButtonLink href={contentUrl(entry.id, true)} variant="ghost" size="sm" aria-label="Download" title="Download"><Download {...icon} /></ButtonLink></span>
              <Button variant="ghost" size="sm" aria-pressed={info} aria-label="Details" title="Details" onClick={() => setInfo(!info)}><Info {...icon} /></Button>
              <EntryMenu entry={entry} onAction={nothing} />
              <Button variant="ghost" size="sm" aria-label="Close" title="Close" onClick={onClose}><X {...icon} /></Button>
            </div>
          </header>
          <div className={styles.stageRow} data-info={info ? "" : undefined}>
            <div className={styles.canvas} onClick={event => { if (event.target instanceof Element && !event.target.closest("img, video, audio, iframe, pre, table, button")) onClose(); }}>
              <div className={styles.file} data-kind={entry.render ?? "other"}><Preview key={entry.id} entry={entry} fill /></div>
              {count > 1 ? <>
                <Button className={styles.previous} variant="ghost" size="sm" aria-label="Previous file" disabled={index === 0} onClick={() => step(-1)}><ChevronLeft {...icon} size={20} /></Button>
                <Button className={styles.next} variant="ghost" size="sm" aria-label="Next file" disabled={index === count - 1} onClick={() => step(1)}><ChevronRight {...icon} size={20} /></Button>
              </> : null}
            </div>
            {info ? <aside className={styles.side} aria-label="Details"><FileFacts key={entry.id} entry={entry} /></aside> : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function DetailsOptions({ accountUuid }: { accountUuid: string }) {
  const [version, setVersion] = useState("pair");
  const [back, setBack] = useState("dark");
  const [selected, setSelected] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const load = (path: string) => () => api.get<EntryPage>("/v1/entries", { query: { drive: "", path } });
  const top = useQuery({ queryKey: ["files", "playground", accountUuid], queryFn: load("") });
  const folder = top.data?.items.find(entry => entry.type === "folder" && !systemFolder(entry));
  const inside = useQuery({ queryKey: ["files", "playground", accountUuid, folder?.path], queryFn: load(folder?.path ?? ""), enabled: !!folder });
  const items = directoryGroups((folder ? inside : top).data?.items ?? []).files;
  const entry = items.find(item => item.id === selected);
  const index = items.findIndex(item => item.id === viewing);
  // With the panel open it follows what was last looked at.
  const view = (id: string) => { setViewing(id); setSelected(open => open && id); };
  const step = (by: number) => { const next = items[index + by]; if (next) view(next.id); };
  const pair = version === "pair";
  return (
    <div className={styles.stage}>
      <div className={pair ? styles.beside : styles.before} data-details={entry ? "" : undefined}>
        <div className={files.mainColumn}>
          <PageBar title={folder?.name ?? "My files"} trail={folder ? [{ label: "My files", onClick: nothing }] : undefined} />
          <Page width="default" className={files.page}>
            <p className={files.lead}>{pair ? "Click a file to see it. View details, in its menu, opens the panel; then clicking goes through files there." : "Click a file to open it."}</p>
            <DirectoryView entries={items} layout="list" label="Files" current={entry?.id} onAction={(action, file) => {
              if (action === "details" || (action === "open" && (entry || !pair))) setSelected(file.id); else if (action === "open") view(file.id);
            }} />
          </Page>
        </div>
        {!entry ? null : pair ? <Panel key={entry.id} entry={entry} onClose={() => setSelected(null)} onView={() => view(entry.id)} />
          : <EntryDetail key={entry.id} entry={entry} initialTab="preview" onClose={() => setSelected(null)} onChanged={nothing} />}
      </div>
      {pair && items[index] ? <Lightbox entry={items[index]} index={index} count={items.length} back={back} step={step} onClose={() => setViewing(null)} /> : null}
      <div className={styles.switcher}>
        <SegmentedControl size="xs" label="Version" value={version} onValueChange={setVersion} options={VERSIONS} />
        {pair ? <SegmentedControl size="xs" label="Lightbox" value={back} onValueChange={setBack} options={BACKS} /> : null}
      </div>
    </div>
  );
}
