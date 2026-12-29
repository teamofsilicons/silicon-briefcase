"use client";

/** The Share popover: as it is now, against four tighter ones. The people are samples and nothing is sent. */
import { useState, type ReactNode } from "react";
import { ChevronDown, Globe, X } from "lucide-react";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { CopyButton } from "@teamofsilicons/silicon-ui/copy-button";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { Switch } from "@teamofsilicons/silicon-ui/switch";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { useSessionView } from "@/lib/client/session";
import styles from "./share.module.css";

const URL = "https://briefcase.teamofsilicons.com/s/sample";
const PEOPLE = ["c:grace", "c:alan", "si:scout"];
const KINDS = [{ value: "account", label: "People" }, { value: "team", label: "Team" }, { value: "organization", label: "Organization" }];

function useSample() {
  const [people, setPeople] = useState(PEOPLE);
  const [on, setOn] = useState(true);
  const [kind, setKind] = useState("account");
  const [text, setText] = useState("");
  return { people, on, setOn, kind, setKind, text, setText, remove: (id: string) => setPeople(all => all.filter(one => one !== id)),
    add: () => { const id = text.trim(); if (id) setPeople(all => all.includes(id) ? all : [...all, id]); setText(""); } };
}
type Sample = ReturnType<typeof useSample>;

function Who({ name, size, children }: { name: string; size: "xs" | "sm"; children: ReactNode }) {
  const { account } = useSessionView();
  const you = name === "You";
  return <li className={styles.row}><Avatar size={size} name={you ? account?.display_name || "You" : name.replace(/^\w+:/, "")} src={you ? account?.pfp_url ?? undefined : undefined} /><span className={styles.name}>{name}</span>{children}</li>;
}
const Note = ({ children }: { children: ReactNode }) => <span className={styles.note}>{children}</span>;
const Remove = ({ name, onClick }: { name: string; onClick: () => void }) => <button type="button" className={styles.remove} aria-label={`Remove access for ${name}`} title="Remove" onClick={onClick}><X size={14} strokeWidth={2} aria-hidden="true" /></button>;
const Mark = () => <span className={styles.globe}><Globe size={14} strokeWidth={2} aria-hidden="true" /></span>;

function Field({ sample, hint, invite }: { sample: Sample; hint: string; invite?: boolean }) {
  return <form className={styles.field} onSubmit={event => { event.preventDefault(); sample.add(); }}>
    <input aria-label="Add someone" placeholder={hint} value={sample.text} onChange={event => sample.setText(event.target.value)} />
    {invite && sample.text.trim() ? <Button type="submit" size="xs">Share</Button> : null}
  </form>;
}

/** The browser's own list, drawn as quiet words. */
function Pick({ label, value, options, onChange }: { label: string; value: string; options: [string, string][]; onChange: (value: string) => void }) {
  return <span className={styles.pick}><select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>{options.map(([key, words]) => <option key={key} value={key}>{words}</option>)}</select><ChevronDown size={12} strokeWidth={2} aria-hidden="true" /></span>;
}

function Listed({ sample, size, children }: { sample: Sample; size: "xs" | "sm"; children?: ReactNode }) {
  return <ul className={styles.list}><Who name="You" size={size}><Note>Owner</Note></Who>
    {sample.people.map(id => <Who key={id} name={id} size={size}><Note>Can view</Note><Remove name={id} onClick={() => sample.remove(id)} /></Who>)}{children}</ul>;
}

function Address({ on }: { on: boolean }) {
  return on ? <div className={styles.address}><span>{URL.replace("https://", "")}</span><CopyButton variant="plain" value={URL} label="Copy Link" /></div> : null;
}

function Now() {
  const sample = useSample();
  return <div className={styles.card} data-look="now">
    <SegmentedControl className={styles.segments} label="Share with" size="sm" options={KINDS} value={sample.kind} onValueChange={sample.setKind} />
    <Field sample={sample} hint="Search people, c:ada, or si:scout" />
    <Listed sample={sample} size="sm" />
    <div className={styles.link}><Mark /><div className={styles.words}><p>Anyone with the link</p><p>{sample.on ? "Can view without signing in" : "Only people with access can open it"}</p></div><Switch aria-label="Anyone with the link" checked={sample.on} onCheckedChange={sample.setOn} /></div>
    <Address on={sample.on} />
  </div>;
}

/** The same parts, each one step smaller, with near things nearer and different things further apart. */
function Tighter() {
  const sample = useSample();
  return <div className={styles.card}>
    <div className={styles.group}>
      <SegmentedControl className={styles.segments} label="Share with" size="xs" options={KINDS} value={sample.kind} onValueChange={sample.setKind} />
      <Field sample={sample} hint="Name, c:ada or si:scout" invite />
    </div>
    <Listed sample={sample} size="xs" />
    <div className={styles.group}>
      <div className={styles.link}><Mark /><p className={styles.name}>Anyone with the link</p><Switch className={styles.small} aria-label="Anyone with the link" checked={sample.on} onCheckedChange={sample.setOn} /></div>
      <Address on={sample.on} />
    </div>
  </div>;
}

/** No tabs: one field finds people, teams and organizations. The link is one more line in the list. */
function OneField() {
  const sample = useSample();
  return <div className={styles.card}>
    <Field sample={sample} hint="Add a person, team or organization" invite />
    <Listed sample={sample} size="xs">
      <li className={styles.row}><Mark /><span className={styles.name}>Anyone with the link</span>{sample.on ? <CopyButton className={styles.copyIcon} variant="plain" iconOnly value={URL} label="Copy Link" /> : null}<Switch className={styles.small} aria-label="Anyone with the link" checked={sample.on} onCheckedChange={sample.setOn} /></li>
    </Listed>
  </div>;
}

/** People above, the link in a strip of its own at the foot. */
function Foot() {
  const sample = useSample();
  return <div className={styles.card} data-look="foot">
    <div className={styles.top}><Field sample={sample} hint="Add a person, team or organization" invite /><Listed sample={sample} size="xs" /></div>
    <div className={styles.strip}><Switch className={styles.small} aria-label="Anyone with the link" checked={sample.on} onCheckedChange={sample.setOn} /><p className={styles.name}>Anyone with the link</p>{sample.on ? <CopyButton variant="plain" value={URL} label="Copy" /> : <Note>Off</Note>}</div>
  </div>;
}

/** Every line ends in the same small list: what they may do, or Remove. The link is a line like the others. */
function Menus() {
  const sample = useSample();
  const [rights, setRights] = useState<Record<string, string>>({});
  return <div className={styles.card}>
    <Field sample={sample} hint="Add a person, team or organization" invite />
    <ul className={styles.list}>
      <Who name="You" size="xs"><Note>Owner</Note></Who>
      {sample.people.map(id => <Who key={id} name={id} size="xs"><Pick label={`Access for ${id}`} value={rights[id] ?? "view"} options={[["view", "Can view"], ["edit", "Can edit"], ["remove", "Remove"]]} onChange={value => value === "remove" ? sample.remove(id) : setRights(all => ({ ...all, [id]: value }))} /></Who>)}
      <li className={styles.row}><Mark /><span className={styles.name}>Anyone with the link</span><Pick label="Anyone with the link" value={sample.on ? "view" : "off"} options={[["view", "Can view"], ["off", "No access"]]} onChange={value => sample.setOn(value === "view")} /></li>
    </ul>
    {sample.on ? <div className={styles.end}><CopyButton value={URL} label="Copy Link" /></div> : null}
  </div>;
}

const VERSIONS: [string, string, () => ReactNode][] = [
  ["Now", "28px photos, one gap between everything", Now],
  ["A. Tighter", "Same parts, a step smaller", Tighter],
  ["B. One field", "No tabs, link is a line in the list", OneField],
  ["C. Link at the foot", "People above, link in its own strip", Foot],
  ["D. Small lists", "Access and Remove in one place", Menus],
];

export function ShareOptions() {
  return <>
    <PageBar title="Share popover" />
    <Page width="default"><div className={styles.stage}>{VERSIONS.map(([name, about, Version]) => <section key={name} aria-label={name}><h2>{name}</h2><p>{about}</p><Version /></section>)}</div></Page>
  </>;
}
