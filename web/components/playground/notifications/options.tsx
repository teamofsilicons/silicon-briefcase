"use client";

/**
 * The bell: as it is now, against four ways of making news noticed and quick to deal with. Everything is a sample and
 * nothing is sent. In all of them, opening the bell counts as seeing the news, so its number goes; what waits for an answer
 * keeps its number until it is answered. The service can do both today (it marks the whole inbox read, and accepts or
 * dismisses a waiting share).
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useAnimate, useReducedMotion } from "motion/react";
import { Bell, X } from "lucide-react";
import { Bell as KubaiBell, BellDot, X as KubaiX } from "kubai-icons-react/line";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { Badge } from "@teamofsilicons/silicon-ui/badge";
import { Button } from "@teamofsilicons/silicon-ui/button";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import mailbox from "@/components/briefcase/art/mailbox.webp";
import { FileIcon } from "@/components/briefcase/file-kind";
import styles from "./options.module.css";

type Sample = { name: string; type?: "folder" };
type News = { id: string; who: string; kind: "shared" | "removed"; files: Sample[]; when: string; day: string; time: string; fresh: boolean };
type Ask = { id: string; who: string; account: string; file: Sample };

const NEWS: News[] = [
  { id: "n1", who: "Grace", kind: "shared", files: [{ name: "Launch film.mp4" }], when: "12 min", day: "Today", time: "4:48 PM", fresh: true },
  { id: "n2", who: "scout", kind: "shared", files: [{ name: "Languages.md" }, { name: "Credits.xlsx" }, { name: "Sign-in.png" }, { name: "Plan.pdf" }], when: "2 h", day: "Today", time: "2:58 PM", fresh: true },
  { id: "n3", who: "Alan", kind: "shared", files: [{ name: "Brand", type: "folder" }], when: "Yesterday", day: "Yesterday", time: "6:52 PM", fresh: true },
  { id: "n4", who: "Grace", kind: "shared", files: [{ name: "Budget.xlsx" }, { name: "Notes.txt" }], when: "Tuesday", day: "Tuesday, December 22", time: "11:58 AM", fresh: false },
  { id: "n5", who: "Alan", kind: "removed", files: [{ name: "Old logo.svg" }], when: "Tuesday", day: "Tuesday, December 22", time: "9:14 AM", fresh: false },
];
const ASK: Ask = { id: "a1", who: "Nia", account: "c:nia", file: { name: "Interview.mov" } };
const ARRIVALS: Omit<News, "id">[] = [
  { who: "Grace", kind: "shared", files: [{ name: "Poster.png" }], when: "Now", day: "Today", time: "5:00 PM", fresh: true },
  { who: "scout", kind: "shared", files: [{ name: "Weekly report.pdf" }, { name: "Numbers.csv" }], when: "Now", day: "Today", time: "5:00 PM", fresh: true },
  { who: "Alan", kind: "shared", files: [{ name: "Icons", type: "folder" }], when: "Now", day: "Today", time: "5:00 PM", fresh: true },
];

const icon = (file: Sample, size?: "quiet" | "large") => <FileIcon size={size} entry={{ type: file.type ?? "file", name: file.name, content_type: null }} />;
const many = (files: Sample[]) => files.length === 1 ? (files[0]!.type ? "a folder" : "a file") : `${files.length} files`;
const deed = (news: News) => news.kind === "removed" ? "removed your access" : `shared ${many(news.files)}`;
const names = (files: Sample[]) => files.length < 3 ? files.map(file => file.name).join(", ") : `${files[0]!.name}, ${files[1]!.name} and ${files.length - 2} more`;
const spring = { type: "spring", visualDuration: 0.4, bounce: 0 } as const;

/** The samples, what has been seen, and what still waits. */
function useSample(open: boolean) {
  const [news, setNews] = useState(NEWS);
  const [ask, setAsk] = useState<Ask | null>(ASK);
  const [said, setSaid] = useState("");
  const count = useRef(0);
  const unseen = news.filter(one => one.fresh).length;
  const arrive = useCallback(() => {
    const next = { ...ARRIVALS[count.current % ARRIVALS.length]!, id: `x${count.current}` };
    count.current += 1;
    setNews(all => [next, ...all]);
    return next;
  }, []);
  const see = useCallback((id?: string) => setNews(all => all.map(one => !id || one.id === id ? { ...one, fresh: false } : one)), []);
  const go = useCallback((files: Sample[]) => setSaid(files.length > 1 ? "This would show them in Shared with me." : `This would open ${files[0]!.name}.`), []);
  const answer = useCallback((yes: boolean) => { setAsk(null); setSaid(yes ? "Accepted. It would now be in Shared with me." : "Dismissed. Nia isn’t told."); }, []);
  return { news, ask, unseen, arrive, see, go, answer, said, open };
}
type Data = ReturnType<typeof useSample>;

/** The files themselves, as a small pile that spreads under the pointer. */
function Pile({ files, large }: { files: Sample[]; large?: boolean }) {
  return <span className={styles.pile} data-large={large ? "" : undefined} data-count={Math.min(files.length, 3)} aria-hidden="true">
    {files.slice(0, 3).map(file => <span key={file.name} className={styles.sheet}>{icon(file, large ? "large" : undefined)}</span>)}
  </span>;
}

function AskRow({ ask, answer }: { ask: Ask; answer: Data["answer"] }) {
  return <div className={styles.ask}>
    <Avatar name={ask.who} size="md" aria-hidden="true" />
    <div className={styles.words}>
      <p className={styles.said}><b>{ask.who}</b> wants to share a file</p>
      <p className={styles.detail}>{ask.account} · {ask.file.name}</p>
      <div className={styles.answers}>
        <Button size="sm" onClick={() => answer(true)}>Accept</Button>
        <Button size="sm" variant="ghost" onClick={() => answer(false)}>Dismiss</Button>
      </div>
    </div>
    <Pile files={[ask.file]} />
  </div>;
}

/** One line of news. One file opens; several unfold where they are. */
function NewsRow({ news, go }: { news: News; go: Data["go"] }) {
  const [unfolded, setUnfolded] = useState(false);
  const id = useId();
  const one = news.files.length === 1;
  const inside = <>
    <Avatar name={news.who} size="md" aria-hidden="true" />
    <span className={styles.words}>
      <span className={styles.said}><b>{news.who}</b> {deed(news)} <span className={styles.when}>{news.when}</span></span>
      <span className={styles.detail}>{names(news.files)}</span>
    </span>
    <Pile files={news.files} />
  </>;
  return <motion.li layout="position" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
    {news.kind === "removed" ? <span className={styles.row}>{inside}</span>
      : one ? <button type="button" className={styles.row} onClick={() => go(news.files)}>{inside}</button>
      : <button type="button" className={styles.row} aria-expanded={unfolded} aria-controls={id} onClick={() => setUnfolded(now => !now)}>{inside}</button>}
    {one ? null : <div id={id} className={styles.fold} data-open={unfolded ? "" : undefined} inert={!unfolded}><ul>
      {news.files.map(file => <li key={file.name}><button type="button" className={styles.file} onClick={() => go([file])}>{icon(file, "quiet")}<span>{file.name}</span></button></li>)}
    </ul></div>}
  </motion.li>;
}

const CaughtUp = ({ children }: { children?: ReactNode }) => <div className={styles.caught}>
  {/* eslint-disable-next-line @next/next/no-img-element -- a small local picture */}
  <img src={mailbox.src} width={96} height={Math.round(96 * mailbox.height / mailbox.width)} alt="" />
  <p>You’re all caught up</p>{children}
</div>;

/** 1 and 2: what needs an answer, then what is new since you last looked, then the rest. */
function List({ data, fresh }: { data: Data; fresh: ReadonlySet<string> }) {
  const isNew = (one: News) => one.fresh || fresh.has(one.id);
  const groups: [string, News[]][] = [["New", data.news.filter(isNew)], ["Earlier", data.news.filter(one => !isNew(one))]];
  return <>
    {data.ask ? <section className={styles.group} aria-label="Needs your answer"><h3>Needs your answer</h3><AskRow ask={data.ask} answer={data.answer} /></section> : null}
    {groups.map(([label, items]) => items.length ? <section key={label} className={styles.group} data-new={label === "New" ? "" : undefined} aria-label={label}>
      <h3>{label}</h3><ul>{items.map(one => <NewsRow key={one.id} news={one} go={data.go} />)}</ul>
    </section> : null)}
  </>;
}

/** 4: the file is the headline; who and when sit under it in one quiet line. One size of text, two inks. */
const headline = (files: Sample[]) => files.length === 1 ? files[0]!.name : `${files[0]!.name} and ${files.length - 1} more`;
const byline = (news: News) => `${news.who} ${news.kind === "removed" ? "removed your access" : "shared"} · ${news.when}`;

function Line({ files, under, children }: { files: Sample[]; under: string; children?: ReactNode }) {
  return <><span className={styles.mark} aria-hidden="true">{icon(files[0]!)}</span><span className={styles.words}>
    <span className={styles.headline}>{headline(files)}</span><span className={styles.byline}>{under}</span>{children}
  </span></>;
}

function PlainRow({ news, go }: { news: News; go: Data["go"] }) {
  const [unfolded, setUnfolded] = useState(false);
  const id = useId();
  const one = news.files.length === 1;
  const inside = <Line files={news.files} under={byline(news)} />;
  return <motion.li layout="position" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
    {news.kind === "removed" ? <span className={styles.row}>{inside}</span>
      : one ? <button type="button" className={styles.row} onClick={() => go(news.files)}>{inside}</button>
      : <button type="button" className={styles.row} aria-expanded={unfolded} aria-controls={id} onClick={() => setUnfolded(now => !now)}>{inside}</button>}
    {one ? null : <div id={id} className={styles.fold} data-open={unfolded ? "" : undefined} inert={!unfolded}><ul>
      {news.files.map(file => <li key={file.name}><button type="button" className={styles.file} onClick={() => go([file])}><span className={styles.plainName}>{file.name}</span></button></li>)}
    </ul></div>}
  </motion.li>;
}

function PlainList({ data, fresh }: { data: Data; fresh: ReadonlySet<string> }) {
  const isNew = (one: News) => one.fresh || fresh.has(one.id);
  const latest = data.news.filter(isNew), earlier = data.news.filter(one => !isNew(one));
  return <>
    {data.ask || latest.length ? <ul className={styles.plain} aria-label="New">
      {data.ask ? <li className={styles.row} data-ask=""><Line files={[data.ask.file]} under={`${data.ask.who} (${data.ask.account}) wants to share this`}>
        <span className={styles.answers}><Button size="sm" onClick={() => data.answer(true)}>Accept</Button><Button size="sm" variant="ghost" onClick={() => data.answer(false)}>Dismiss</Button></span>
      </Line></li> : null}
      {latest.map(one => <PlainRow key={one.id} news={one} go={data.go} />)}
    </ul> : null}
    {earlier.length ? <section className={styles.plain} data-earlier="" aria-label="Earlier"><h3>Earlier</h3><ul>{earlier.map(one => <PlainRow key={one.id} news={one} go={data.go} />)}</ul></section> : null}
  </>;
}

/** 3: one at a time. Open it, or go on to the next, until there is nothing left. */
function Deck({ data }: { data: Data }) {
  const still = useReducedMotion();
  const waiting = data.news.filter(one => one.fresh);
  const total = waiting.length + (data.ask ? 1 : 0);
  const top: { id: string; ask?: Ask; news?: News } | null = data.ask ? { id: data.ask.id, ask: data.ask } : waiting[0] ? { id: waiting[0].id, news: waiting[0] } : null;
  const files = top?.ask ? [top.ask.file] : top?.news?.files ?? [];
  if (!top) return <><CaughtUp /><section className={styles.group} aria-label="Earlier"><h3>Earlier</h3><ul>{data.news.map(one => <NewsRow key={one.id} news={one} go={data.go} />)}</ul></section></>;
  const next = () => top.news && data.see(top.news.id);
  return <div className={styles.deck} data-under={Math.min(total - 1, 2)}>
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.article key={top.id} className={styles.top} aria-label={`${total} left`}
        initial={{ scale: 0.95, y: 10, opacity: 0.4 }} animate={{ scale: 1, y: 0, x: 0, opacity: 1 }} exit={still ? { opacity: 0 } : { x: -360, rotate: -6, opacity: 0 }} transition={spring}
        drag={top.news && !still ? "x" : false} dragConstraints={{ left: 0, right: 0 }} dragElastic={0.7} dragSnapToOrigin
        onDragEnd={(_, info) => { if (Math.abs(info.offset.x) > 90 || Math.abs(info.velocity.x) > 500) next(); }}>
        <div className={styles.from}>
          <Avatar name={top.ask?.who ?? top.news!.who} size="md" aria-hidden="true" />
          <span className={styles.words}>
            <span className={styles.said}><b>{top.ask?.who ?? top.news!.who}</b> {top.ask ? "wants to share a file" : deed(top.news!)}</span>
            <span className={styles.detail}>{top.ask ? top.ask.account : top.news!.when}</span>
          </span>
          <span className={styles.left}>{total} left</span>
        </div>
        <div className={styles.show}><Pile files={files} large /><p>{names(files)}</p></div>
        <div className={styles.choose}>
          {top.ask ? <><Button size="sm" variant="secondary" onClick={() => data.answer(false)}>Dismiss</Button><Button size="sm" onClick={() => data.answer(true)}>Accept</Button></>
            : <><Button size="sm" variant="secondary" onClick={next}>Next</Button><Button size="sm" onClick={() => { data.go(files); next(); }}>{files.length > 1 ? "See Files" : "Open"}</Button></>}
        </div>
      </motion.article>
    </AnimatePresence>
  </div>;
}

/** What the bell opens today. */
function Now({ data }: { data: Data }) {
  const days = [...new Set(data.news.map(one => one.day))];
  return <>{days.map(day => <section key={day} className={styles.oldDay}><h3>{day}</h3>
    {data.news.filter(one => one.day === day).map(one => <div key={one.id} className={styles.oldEntry}><Avatar name={one.who} size="sm" aria-hidden="true" /><div>
      <p><span><b>{one.who}</b> {one.kind === "removed" ? "removed your access to a file" : deed(one)}</span><time>{one.time}</time></p>
      {one.files.map(file => <button key={file.name} type="button" className={styles.file} onClick={() => data.go([file])}>{icon(file, "quiet")}<span>{file.name}</span>{one.fresh ? <i /> : null}</button>)}
    </div></div>)}
  </section>)}</>;
}

/** 2: the news itself comes out of the bell, waits a moment, and goes back in. It stays while the pointer or focus is on it. */
function Arrival({ news, plain, go, done }: { news: News; plain: boolean; go: () => void; done: () => void }) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(done, 6000);
    return () => window.clearTimeout(timer);
  }, [held, done]);
  return <motion.div className={styles.arrival} initial={{ opacity: 0, scale: 0.3, y: -20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.2, y: -20 }} transition={{ type: "spring", visualDuration: 0.42, bounce: 0.16 }}
    onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
    <button type="button" className={styles.row} onClick={go}>
      {plain ? <Line files={news.files} under={byline(news)} /> : <><Avatar name={news.who} size="md" aria-hidden="true" />
      <span className={styles.words}><span className={styles.said}><b>{news.who}</b> {deed(news)}</span><span className={styles.detail}>{names(news.files)}</span></span>
      <Pile files={news.files} /></>}
    </button>
    <button type="button" className={styles.close} aria-label="Hide" onClick={done}>{plain ? <KubaiX size={14} trigger="auto" /> : <X size={14} strokeWidth={2} aria-hidden="true" />}</button>
  </motion.div>;
}

type Look = "now" | "list" | "drop" | "deck" | "plain";
const LOOKS: { value: Look; label: string; about: string }[] = [
  { value: "now", label: "Now", about: "Grouped by day, a dot on every file. The number stays until you press Mark all read." },
  { value: "list", label: "1. New first", about: "What needs an answer, then what is new, then the rest. The bell gives one small swing when something comes." },
  { value: "drop", label: "2. Out of the bell", about: "The news comes out of the bell for six seconds, then goes back in. The list is the same as 1." },
  { value: "deck", label: "3. One at a time", about: "A pile you work through: open it or go to the next, until you’re caught up." },
  { value: "plain", label: "4. File first", about: "The file is the headline, with who and when under it. News comes out of the bell as in 2." },
];

type BellLook = "pill" | "inside" | "dot" | "corner";
const BELLS: { value: BellLook; label: string; about: string }[] = [
  { value: "pill", label: "A. Together", about: "The bell and its number are one button, which fills with blue when there is news and empties when you’ve seen it." },
  { value: "inside", label: "B. Inside", about: "The bell itself fills in and carries the number." },
  { value: "dot", label: "C. Dot", about: "Only says there is news. How many is for the list." },
  { value: "corner", label: "Before", about: "A number on the bell’s corner." },
];

/** The number, which rolls up when it changes. */
const Rolling = ({ count }: { count: number }) => <AnimatePresence mode="popLayout" initial={false}>
  <motion.span key={count} initial={{ y: 8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -8, opacity: 0 }} transition={{ duration: 0.2 }}>{count > 9 ? "9+" : count}</motion.span>
</AnimatePresence>;

function Stage({ look, bellLook }: { look: Look; bellLook: BellLook }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<News | null>(null);
  const [bell, swing] = useAnimate<HTMLSpanElement>();
  const still = useReducedMotion();
  const frame = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLDivElement>(null);
  const data = useSample(open);
  const { see, arrive, unseen, ask, news } = data;
  const count = Math.max(0, unseen - (shown ? 1 : 0)) + (look !== "now" && ask ? 1 : 0);
  const drops = look === "drop" || look === "plain";
  const listed = look === "list" || drops;

  const toggle = (next: boolean) => {
    setOpen(next);
    setShown(null);
    if (next && listed) { setFresh(new Set(news.filter(one => one.fresh).map(one => one.id))); see(); }
    if (!next) setFresh(new Set());
  };
  const close = useCallback(() => { setOpen(false); setFresh(new Set()); }, []);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!frame.current?.contains(event.target as Node)) close(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { close(); button.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key); };
  }, [open, close]);

  /* Kubai's bell rings with its own motion; the earlier one swings. The short wait lets the bell change its shape first. */
  const kubai = look !== "now" && bellLook !== "corner";
  const [ringing, setRinging] = useState(false);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(window.clearTimeout), []);
  const ring = useCallback(() => {
    if (still) return;
    if (!kubai) { if (bell.current) void swing(bell.current, { rotate: [0, 14, -11, 7, -3, 0] }, { duration: 0.7, ease: "easeInOut" }); return; }
    timers.current.forEach(window.clearTimeout);
    timers.current = [window.setTimeout(() => setRinging(true), 80), window.setTimeout(() => setRinging(false), 1200)];
  }, [still, kubai, bell, swing]);
  const back = useCallback(() => { setShown(null); ring(); }, [ring]);
  const send = () => {
    const next = arrive();
    if (open && listed) { setFresh(ids => new Set(ids).add(next.id)); see(next.id); return; }
    if (drops && !open) setShown(next);
    else if (look !== "now") ring();
  };

  return <>
    <div className={styles.tools}><Button size="sm" variant="secondary" onClick={send}>Send Me Something</Button><p role="status">{data.said}</p></div>
    <div className={styles.stage}>
      <div className={styles.bar} ref={frame}>
        <div ref={button} className={styles.bell} data-look={look} data-bell={look === "now" ? undefined : bellLook} data-news={count ? "" : undefined}>
          <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={id} aria-label={count ? `Sample notifications, ${count} new` : "Sample notifications"} onClick={() => toggle(!open)}>
            <span ref={bell} className={styles.swing}>{!kubai ? <Bell size={18} strokeWidth={2} aria-hidden="true" />
              : bellLook === "dot" && count ? <BellDot size={20} badgeColor="var(--accent)" trigger="auto" hover={ringing} />
              : <KubaiBell size={bellLook === "inside" && count ? 28 : 20} variant={count ? "fill" : "outline"} trigger="auto" hover={ringing} />}</span>
            {look === "now" ? count ? <Badge tone="warning" size="sm" aria-hidden="true">{count}</Badge> : null
              : bellLook === "inside" ? count ? <span className={styles.within} aria-hidden="true"><Rolling count={count} /></span> : null
              : bellLook === "pill" ? <span className={styles.beside} data-open={count ? "" : undefined} aria-hidden="true"><span>{count ? <Rolling count={count} /> : null}</span></span>
              : bellLook === "dot" ? null
              : <AnimatePresence>{count ? <motion.span key="count" className={styles.count} aria-hidden="true" initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} transition={spring}>
                <Rolling count={count} />
              </motion.span> : null}</AnimatePresence>}
          </Button>
        </div>
        <div aria-live="polite"><AnimatePresence>{shown ? <Arrival key={shown.id} news={shown} plain={look === "plain"} done={back} go={() => { if (shown.files.length > 1) return toggle(true); data.go(shown.files); see(shown.id); setShown(null); }} /> : null}</AnimatePresence></div>
        <AnimatePresence>{open ? <motion.div key="panel" id={id} role="dialog" aria-label="Sample notifications" className={styles.panel} data-look={look} initial={{ opacity: 0, scale: 0.96, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}>
          <div className={styles.head}><h2>Notifications</h2>{look === "now" && unseen ? <Button variant="ghost" size="xs" onClick={() => see()}>Mark all read</Button> : null}</div>
          <div className={styles.scroll} data-look={look}>{look === "now" ? <Now data={data} /> : look === "deck" ? <Deck data={data} /> : look === "plain" ? <PlainList data={data} fresh={fresh} /> : <List data={data} fresh={fresh} />}</div>
        </motion.div> : null}</AnimatePresence>
      </div>
      <div className={styles.page} aria-hidden="true" />
    </div>
  </>;
}

export function NotificationOptions() {
  const [look, setLook] = useState<Look>("plain");
  const [bellLook, setBellLook] = useState<BellLook>("pill");
  return <div className={styles.options}>
    <SegmentedControl label="Design" options={LOOKS} value={look} onValueChange={value => setLook(value as Look)} />
    <p className={styles.about}>{LOOKS.find(one => one.value === look)!.about}</p>
    {look === "now" ? null : <><SegmentedControl label="Bell" options={BELLS} value={bellLook} onValueChange={value => setBellLook(value as BellLook)} />
    <p className={styles.about}>{BELLS.find(one => one.value === bellLook)!.about}</p></>}
    <Stage key={look} look={look} bellLook={look === "now" ? "corner" : bellLook} />
  </div>;
}
