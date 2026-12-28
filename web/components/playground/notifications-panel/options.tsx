"use client";

/**
 * What the bell opens, six new ways and as it was before E was built, all open at once so they can be compared. "Yours" reads your own notifications, without
 * marking them read; the rest are samples. Nothing here opens a file or answers anyone.
 */
import { useId, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { Button } from "@teamofsilicons/silicon-ui/button";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { useApps } from "@/components/briefcase/apps";
import mailbox from "@/components/briefcase/art/mailbox.webp";
import { FileIcon } from "@/components/briefcase/file-kind";
import { useAccounts, usePeople } from "@/components/briefcase/people-query";
import { shownName } from "@/components/briefcase/person-label";
import { api } from "@/lib/client/api";
import { clearName } from "@/lib/briefcase/file-names";
import type { Notification } from "@/lib/briefcase/types";
import now from "./before.module.css";
import styles from "./options.module.css";

type File = { name: string; folder?: boolean };
/** One person doing one thing, on one day. */
type News = { id: string; who: string; photo?: string; kind: string; files: File[]; when: string; day: string; time: string; fresh: boolean };
type Ask = { who: string; account: string; file: File };
type Data = { news: News[]; ask: Ask | null; answer: () => void; open: (files: File[]) => void };

const files = (...names: string[]): File[] => names.map(name => ({ name, folder: !name.includes(".") }));
const news = (id: string, who: string, names: string[], when: string, day: string, time: string, fresh: boolean, kind = "access_granted"): News => ({ id, who, kind, files: files(...names), when, day, time, fresh });
const FEW = [
  news("1", "Grace", ["Launch film.mp4"], "12 min", "Today", "4:48 PM", true),
  news("2", "scout", ["Languages.md", "Credits.xlsx", "Sign-in.png", "Plan.pdf"], "2 h", "Today", "2:58 PM", true),
  news("3", "Alan", ["Brand"], "Yesterday", "Yesterday", "6:52 PM", true),
  news("4", "Grace", ["Budget.xlsx", "Notes.txt"], "Tuesday", "Tuesday, December 22", "11:58 AM", false),
  news("5", "Alan", ["Old logo.svg"], "Tuesday", "Tuesday, December 22", "9:14 AM", false, "access_revoked"),
];
const BUSY = [
  news("b1", "scout", ["Weekly report.pdf", "Numbers.csv", "Chart.png", "Summary.md", "Sources.json", "Interviews.docx", "Slides.pptx"], "Now", "Today", "5:00 PM", true),
  news("b2", "Grace", ["A very long file name that someone forgot to shorten, final version 3.mov"], "8 min", "Today", "4:52 PM", true),
  news("b3", "Nia", ["Contracts"], "1 h", "Today", "3:58 PM", true),
  ...FEW,
];
const ASK: Ask = { who: "Nia", account: "c:nia", file: { name: "Interview.mov" } };

const icon = (file: File, size?: "quiet" | "large") => <FileIcon size={size} entry={{ type: file.folder ? "folder" : "file", name: file.name, content_type: null }} />;
const amount = (all: File[]) => all.length > 1 ? `${all.length} ${all.every(file => file.folder) ? "folders" : "files"}` : all[0]?.folder ? "a folder" : "a file";
const headline = (all: File[]) => all.length > 1 ? `${all[0]!.name} and ${all.length - 1} more` : all[0]?.name ?? "A file";
const closed = (one: News) => one.kind === "access_revoked";
/** What they did, with nothing after it. */
const did = (kind: string) => ({ access_granted: "shared", access_revoked: "removed your access", access_requested: "asked for access", access_request_decided: "answered your request" })[kind] ?? "updated";
/** What they did, to `what`. */
const didTo = (kind: string, what: string) => ({ access_granted: `shared ${what}`, access_revoked: `removed your access to ${what}`, access_requested: `asked for access to ${what}`, access_request_decided: `answered your request for ${what}` })[kind] ?? `updated ${what}`;

function whenOf(value: string) {
  const date = new Date(value), today = new Date();
  const midnight = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round((midnight(today) - midnight(date)) / 86_400_000), minutes = Math.floor((today.getTime() - date.getTime()) / 60_000);
  const day = days === 0 ? "Today" : days === 1 ? "Yesterday" : date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const when = days === 0 ? minutes < 1 ? "Now" : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h` : days === 1 ? "Yesterday" : days < 7 ? date.toLocaleDateString(undefined, { weekday: "long" }) : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return { day, when, time: date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) };
}

/** Your own, as the bell has them: reading the list marks nothing. */
function useYours() {
  const inbox = useQuery({ queryKey: ["inbox", ""], queryFn: () => api.get<{ items: Notification[]; unread_count: number }>("/v1/notifications") });
  const items = inbox.data?.items ?? [];
  const people = usePeople();
  const accounts = useAccounts(items.map(item => item.actor?.type === "application" ? null : item.actor?.id));
  const app = useApps(items.map(item => item.actor?.type === "application" ? item.actor.id : null));
  const groups = new Map<string, News>();
  for (const { id, actor, kind, read, subject, created_at } of items) {
    if (!subject) continue;
    const at = whenOf(created_at), key = `${actor?.id} ${kind} ${at.day} ${read}`;
    // The people list can know someone by ID alone, so their profile fills in the name and photo it lacks.
    const known = people.data?.items.find(one => one.uuid === actor?.id), profile = accounts.get(actor?.id ?? "")?.data;
    const person = { id: known?.id ?? profile?.id, display_name: known?.display_name ?? profile?.display_name };
    const group = groups.get(key) ?? { id, kind, fresh: !read, files: [], ...at, who: !actor ? "Briefcase" : actor.type === "application" ? app(actor.id).name : shownName(person), photo: known?.pfp_url ?? profile?.pfp_url ?? undefined };
    const name = clearName(subject.name);
    if (!group.files.some(file => file.name === name)) group.files.push({ name, folder: subject.type === "folder" });
    groups.set(key, group);
  }
  // With everything read there would be nothing new to look at, so the newest three stand in, and the page says so.
  const news = [...groups.values()], pretend = news.length > 0 && !news.some(one => one.fresh);
  return { news: pretend ? news.map((one, index) => index < 3 ? { ...one, fresh: true } : one) : news, pretend, loading: inbox.isPending };
}

/* ── Parts ── */

/** A row that opens its one file, unfolds its several, or does neither when access is gone. */
function Row({ one, open, className, children }: { one: News; open: Data["open"]; className?: string; children: ReactNode }) {
  const [unfolded, setUnfolded] = useState(false);
  const id = useId();
  const row = `${styles.row} ${className ?? ""}`;
  if (closed(one)) return <li><span className={row}>{children}</span></li>;
  if (one.files.length < 2) return <li><button type="button" className={row} onClick={() => open(one.files)}>{children}</button></li>;
  return <li>
    <button type="button" className={row} aria-expanded={unfolded} aria-controls={id} onClick={() => setUnfolded(was => !was)}>{children}</button>
    <div id={id} className={styles.fold} data-open={unfolded ? "" : undefined} inert={!unfolded}><ul>
      {one.files.map(file => <li key={file.name}><button type="button" className={styles.file} onClick={() => open([file])}>{icon(file, "quiet")}<span>{file.name}</span></button></li>)}
    </ul></div>
  </li>;
}
const Answers = ({ answer }: { answer: () => void }) => <span className={styles.answers}><Button size="sm" onClick={answer}>Accept</Button><Button size="sm" variant="ghost" onClick={answer}>Dismiss</Button></span>;
const Words = ({ title, under, children }: { title: string; under: string; children?: ReactNode }) => <span className={styles.words}><span className={styles.title}>{title}</span><span className={styles.under}>{under}</span>{children}</span>;
const Face = ({ who, photo }: { who: string; photo?: string }) => <Avatar name={who} src={photo} size="md" aria-hidden="true" />;

/** What is new, then the rest under "Earlier", which needs no name when nothing is new. */
function Split({ data, row, first, latest }: { data: Data; row: (one: News) => ReactNode; first?: ReactNode; latest?: ReactNode }) {
  const fresh = data.news.filter(one => one.fresh), rest = data.news.filter(one => !one.fresh);
  const lead = first || latest || fresh.length;
  return <>
    {lead ? <div className={styles.fresh}>{first || !latest ? <ul>{first}{latest ? null : fresh.map(row)}</ul> : null}{latest}</div> : null}
    {rest.length ? <section aria-label="Earlier">{lead ? <h4>Earlier</h4> : null}<ul>{rest.map(row)}</ul></section> : null}
  </>;
}

/* ── The designs ── */

/** The panel as it was until 2026-12-28, in its own styles. */
function Today({ data }: { data: Data }) {
  return <>{[...new Set(data.news.map(one => one.day))].map(day => <section key={day} className={now.day} aria-label={day}><h3 className={now.dayName}>{day}</h3><ul className={now.entries}>
    {data.news.filter(one => one.day === day).map(one => <li key={one.id} className={now.entry}><Avatar name={one.who} src={one.photo} size="sm" aria-hidden="true" /><div className={now.body}>
      <p className={now.said}><span className={now.who}>{one.who}</span> {didTo(one.kind, amount(one.files))}</p><time className={now.time}>{one.time}</time>
      <ul className={now.files}>{one.files.map(file => <li key={file.name}><button type="button" className={`${now.line} ${styles.plainButton}`} disabled={closed(one)} onClick={() => data.open([file])}>{icon(file, "quiet")}<span className={now.file}>{file.name}</span>{one.fresh ? <span className={now.dot} /> : null}</button></li>)}</ul>
    </div></li>)}
  </ul></section>)}</>;
}

/** A: the file is the headline. */
function Files({ data }: { data: Data }) {
  return <Split data={data} first={data.ask ? <li className={styles.row} data-ask="">{icon(data.ask.file)}<Words title={data.ask.file.name} under={`${data.ask.who} (${data.ask.account}) wants to share this`}><Answers answer={data.answer} /></Words></li> : null}
    row={one => <Row key={one.id} one={one} open={data.open}>{icon(one.files[0]!)}<Words title={headline(one.files)} under={`${one.who} ${did(one.kind)} · ${one.when}`} /></Row>} />;
}

/** B: the person is the headline. */
function People({ data }: { data: Data }) {
  return <Split data={data} first={data.ask ? <li className={styles.row} data-ask=""><Face who={data.ask.who} /><Words title={data.ask.who} under={`${data.ask.account} wants to share ${data.ask.file.name}`}><Answers answer={data.answer} /></Words></li> : null}
    row={one => <Row key={one.id} one={one} open={data.open} className={styles.byPerson}><Face who={one.who} photo={one.photo} /><Words title={one.who} under={one.files.length > 1 ? didTo(one.kind, amount(one.files)) : didTo(one.kind, one.files[0]?.name ?? "a file")} /><span className={styles.under}>{one.when}</span></Row>} />;
}

/** C: what is new is laid out like files on a desk, the rest is a list. */
function Desk({ data }: { data: Data }) {
  const [all, setAll] = useState(false);
  const things = data.news.filter(one => one.fresh && !closed(one)).flatMap(one => one.files.map(file => ({ file, one })));
  const shown = all || things.length <= 6 ? things : things.slice(0, 5);
  // Something taken away is not a thing on the desk, so it goes first in the list instead.
  const desk = { ...data, news: data.news.map(one => closed(one) ? { ...one, fresh: false } : one) };
  return <Split data={desk} first={data.ask ? <li className={styles.row} data-ask="">{icon(data.ask.file)}<Words title={data.ask.file.name} under={`${data.ask.who} (${data.ask.account}) wants to share this`}><Answers answer={data.answer} /></Words></li> : null}
    latest={things.length ? <ul className={styles.desk}>
      {shown.map(({ file, one }) => <li key={one.id + file.name}><button type="button" className={styles.thing} onClick={() => data.open([file])}><span className={styles.paper}>{icon(file, "large")}</span><span className={styles.title}>{file.name}</span><span className={styles.under}>{one.who}</span></button></li>)}
      {shown.length < things.length ? <li><button type="button" className={styles.thing} onClick={() => setAll(true)}><span className={styles.paper}>+{things.length - shown.length}</span><span className={styles.title}>Show all</span></button></li> : null}
    </ul> : null}
    row={one => <Row key={one.id} one={one} open={data.open}>{icon(one.files[0]!)}<Words title={headline(one.files)} under={`${one.who} ${did(one.kind)} · ${one.when}`} /></Row>} />;
}

/** D: one thing large, what waits for an answer or else the newest; every other is a single line. */
function Lead({ data }: { data: Data }) {
  const top = data.ask ? null : data.news.find(one => one.fresh && !closed(one)) ?? null;
  const lead = data.ask ? { files: [data.ask.file], under: `${data.ask.who} (${data.ask.account}) wants to share this` } : top ? { files: top.files, under: `${top.who} ${did(top.kind)} · ${top.when}` } : null;
  const rest = { ...data, news: data.news.filter(one => one !== top) };
  return <>
    {lead ? <article className={styles.lead}>{icon(lead.files[0]!, "large")}<p>{headline(lead.files)}</p><span className={styles.under}>{lead.under}</span>
      {data.ask ? <Answers answer={data.answer} /> : <span className={styles.answers}><Button size="sm" onClick={() => data.open(lead.files)}>{lead.files.length > 1 ? "See Files" : "Open"}</Button></span>}</article> : null}
    <Split data={rest} row={one => <Row key={one.id} one={one} open={data.open} className={styles.oneLine}>{icon(one.files[0]!, "quiet")}<span className={styles.title}>{headline(one.files)}</span><span className={styles.under}>{closed(one) ? "Removed" : `${one.who} · ${one.when}`}</span></Row>} />
  </>;
}

/** E: the file is the headline, and the one picture is who did it, with the kind of file on its corner (as Linear and Box do). */
const Badged = ({ who, photo, file }: { who: string; photo?: string; file: File }) => <span className={styles.badged}><Face who={who} photo={photo} /><span className={styles.badge}>{icon(file, "quiet")}</span></span>;
function Both({ data }: { data: Data }) {
  return <Split data={data} first={data.ask ? <li className={`${styles.row} ${styles.byPerson}`} data-ask=""><Badged who={data.ask.who} file={data.ask.file} /><Words title={data.ask.file.name} under={`${data.ask.who} (${data.ask.account}) wants to share this`}><Answers answer={data.answer} /></Words></li> : null}
    row={one => <Row key={one.id} one={one} open={data.open} className={styles.byPerson}><Badged who={one.who} photo={one.photo} file={one.files[0]!} /><Words title={headline(one.files)} under={`${one.who}${one.kind === "access_granted" ? "" : ` ${did(one.kind)}`} · ${one.when}`} /></Row>} />;
}

/** F: one sentence with the file in it, and when under it. Long names wrap, so nothing is cut off. */
const Line = ({ who, before, all, under }: { who: string; before: string; all: File[]; under?: ReactNode }) => {
  // The icon stays with the first word of the name when the line breaks.
  const [first = "", ...others] = headline(all).split(" ");
  return <span className={styles.words}><span className={styles.sentence}><b>{who}</b> {before} <b><span className={styles.glued}><span className={styles.inline}>{all[0] ? icon(all[0], "quiet") : null}</span>{first}</span>{others.length ? ` ${others.join(" ")}` : ""}</b></span>{under}</span>;
};
const TO: Record<string, string> = { access_granted: "shared", access_revoked: "removed your access to", access_requested: "asked for access to", access_request_decided: "answered your request for" };
function Sentence({ data }: { data: Data }) {
  return <Split data={data} first={data.ask ? <li className={`${styles.row} ${styles.byPerson}`} data-ask=""><Face who={data.ask.who} /><Line who={data.ask.who} before={`(${data.ask.account}) wants to share`} all={[data.ask.file]} under={<Answers answer={data.answer} />} /></li> : null}
    row={one => <Row key={one.id} one={one} open={data.open} className={`${styles.byPerson} ${styles.told}`}><Face who={one.who} photo={one.photo} /><Line who={one.who} before={TO[one.kind] ?? "updated"} all={one.files} under={<span className={styles.under}>{one.when}</span>} /></Row>} />;
}

const DESIGNS: { name: string; about: string; Body: (props: { data: Data }) => ReactNode }[] = [
  { name: "A. File first", about: "The file is the headline, who and when sit under it.", Body: Files },
  { name: "B. Person first", about: "The face and name lead, what they did sits under.", Body: People },
  { name: "C. On the desk", about: "New files laid out large, like files on a desk. The rest is a list.", Body: Desk },
  { name: "D. One up front", about: "What needs you, or else the newest, is large. Every other is one line.", Body: Lead },
  { name: "E. File and face", about: "The file is the headline, with who and when under it and their face beside it.", Body: Both },
  { name: "F. A sentence", about: "Who shared what, in one sentence with the file’s icon in it. The time is under it.", Body: Sentence },
  { name: "Before", about: "As it was until E replaced it.", Body: Today },
];

type State = "yours" | "few" | "busy" | "read" | "empty";
const STATES: { value: State; label: string }[] = [{ value: "few", label: "A few" }, { value: "busy", label: "Busy" }, { value: "read", label: "Nothing new" }, { value: "empty", label: "Empty" }, { value: "yours", label: "Yours" }];

function Panels({ state, say }: { state: State; say: (words: string) => void }) {
  const yours = useYours();
  const [answered, setAnswered] = useState(false);
  const list = state === "yours" ? yours.news : state === "few" ? FEW : state === "busy" ? BUSY : state === "read" ? FEW.map(one => ({ ...one, fresh: false })) : [];
  const data: Data = {
    news: list, ask: !answered && (state === "few" || state === "busy") ? ASK : null,
    answer: () => { setAnswered(true); say("Answered. It leaves every design at once."); },
    open: all => say(all.length > 1 ? "This would show them in Shared with me." : `This would open ${all[0]!.name}.`),
  };
  return <>{state === "yours" && yours.pretend ? <p className={styles.note}>You’ve read all of yours, so the newest three are shown as new here.</p> : null}
  <div className={styles.panels}>{DESIGNS.map(({ name, about, Body }) => <section key={name} className={styles.design} aria-label={name}>
    <div><h2>{name}</h2><p>{about}</p></div>
    <div className={styles.panel} role="group" aria-label={`Notifications, ${name}`}>
      <h3 className={name === "Before" ? styles.oldHead : styles.head}>Notifications</h3>
      {state === "yours" && yours.loading ? <p className={styles.none}>Loading yours…</p>
        : list.length === 0 && !data.ask ? <div className={styles.none}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a small local picture */}
          {name === "Before" ? null : <img src={mailbox.src} width={96} height={Math.round(96 * mailbox.height / mailbox.width)} alt="" />}
          <p>You’ll see it here when someone shares with you or changes your access.</p></div>
        : <div className={name === "Before" ? now.scroll : styles.scroll}><Body data={data} /></div>}
    </div>
  </section>)}</div></>;
}

export function PanelOptions() {
  const [state, setState] = useState<State>("few");
  const [said, setSaid] = useState("");
  return <div className={styles.options}>
    <div className={styles.tools}><SegmentedControl label="What is in it" options={STATES} value={state} onValueChange={value => { setState(value as State); setSaid(""); }} /><p role="status">{said}</p></div>
    <Panels key={state} state={state} say={setSaid} />
  </div>;
}
