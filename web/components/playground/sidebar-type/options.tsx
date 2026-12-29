"use client";

/**
 * How light the sidebar can get. The same places in every version; what changes is the size and weight of the words, the
 * size and line of the icons, how the current page is marked, and in the last one how many parts there are. Any version can
 * be tuned, and tried on the real sidebar beside this page. The icons come first, Lucide's against Kubai's
 * (https://icons.kubai.design/icons/); the set chosen there is in every version but Before. Which places there are is at
 * /playground/sidebar.
 */
import { useEffect, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ChevronsUpDown, Plus, Upload } from "lucide-react";
import * as Duo from "./kubai-duotone";
import * as Line from "./kubai-line";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { Button } from "@teamofsilicons/silicon-ui/button";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { Slider } from "@teamofsilicons/silicon-ui/slider";
import { Switch } from "@teamofsilicons/silicon-ui/switch";
import pill from "@/components/foundation/shell/split-pill.module.css";
import { appConfig } from "@/lib/app.config";
import { useCurrentAccount } from "@/lib/client/accounts";
import styles from "./options.module.css";

type Set = "lucide" | "line" | "filled" | "pale" | "tint" | "duotone";
const SETS: { value: Set; label: string; about: string }[] = [
  { value: "lucide", label: "Lucide", about: "In use until solid icons." },
  { value: "line", label: "Kubai line", about: "Outlines, like Lucide’s, drawn a little differently." },
  { value: "filled", label: "Kubai line, filled", about: "Outlines, and the current page’s is solid, as the bell is when it has news." },
  { value: "pale", label: "Kubai line, two shades", about: "Outlines with their small parts paler." },
  { value: "tint", label: "Kubai line, tinted", about: "Outlines with a light fill." },
  { value: "duotone", label: "Kubai two-tone", about: "Soft shapes, the set the file icons use. The line can’t be thinned." },
];
type Name = keyof typeof Line.PLACES;

type Mark = "strong" | "soft" | "none";
/** `line` is the icon's line as drawn, in pixels, so icons of different sizes compare. No icon is size 0. */
type Look = { size: number; weight: number; current: number; icon: number; line: number; mark: Mark; pale: boolean };
type Design = { name: string; about: string; look: Look; least?: boolean };

const NOW: Look = { size: 16, weight: 400, current: 500, icon: 18, line: 1.5, mark: "strong", pale: false };
/** New and Upload keep their own size and line in every version: 16px, 1.5px. */
const PILL: Look = { ...NOW, icon: 16 };
const DESIGNS: Design[] = [
  { name: "Before", about: "As it was until B replaced it: 16px words, 18px icons with a 1.5px line. The current page is bolder and on grey.", look: NOW },
  { name: "A. Thinner", about: "The same sizes. A thinner icon line, one weight for every word, and a lighter grey.", look: { ...NOW, current: 400, line: 1.2, mark: "soft" } },
  { name: "B. Smaller", about: "In use until solid icons (/playground/sidebar). 14px words and 16px icons, with the icon line thinned to match the letters.", look: { size: 14, weight: 400, current: 500, icon: 16, line: 1.2, mark: "soft", pale: false } },
  { name: "C. No grey", about: "Nothing behind the current page. It is dark, and everything else is paler.", look: { size: 14, weight: 400, current: 500, icon: 16, line: 1.2, mark: "none", pale: true } },
  { name: "D. Words only", about: "No icons. Folded to a rail, it would still need them.", look: { size: 16, weight: 400, current: 500, icon: 0, line: 1.2, mark: "none", pale: true } },
  { name: "E. Fewest parts", about: "B, with New and Upload as a plain row, and Docs, Apps and Accounts moved into the account menu.", look: { size: 14, weight: 400, current: 500, icon: 16, line: 1.2, mark: "soft", pale: false }, least: true },
];
const GROUPS = [["/files", "/shared", "/recent"], ["/contacts", "/organizations", "/silicons", "/bin", "/settings"]].map(group => group.map(href => appConfig.nav.find(item => item.href === href)!));

const stroke = (look: Look, size = look.icon) => look.line * 24 / size;
const vars = (look: Look) => ({ "--size": `${look.size}px`, "--weight": look.weight, "--current": look.current }) as CSSProperties;

/** One icon of a set, its line as thick as the look says whatever its size. Kubai's move when their row is hovered, if asked. */
function Glyph({ set, name, look, current, moves }: { set: Set; name: Name; look: Look; current?: boolean; moves?: boolean }) {
  if (set === "lucide") {
    const Icon = name === "add" ? Plus : name === "upload" ? Upload : appConfig.nav.find(item => item.href === name)!.icon;
    return <Icon size={look.icon} strokeWidth={stroke(look)} aria-hidden="true" />;
  }
  const trigger = moves ? "auto" : "none";
  if (set === "duotone" && name !== "add") { const Icon = Duo.PLACES[name]; return <Icon size={look.icon} trigger={trigger} />; }
  const Icon = Line.PLACES[name];
  const variant = set === "pale" ? "line-duo" : set === "tint" ? "solid-tint" : set === "filled" && current ? "fill" : "outline";
  return <Icon size={look.icon} strokeWidth={stroke(look)} variant={variant} trigger={trigger} />;
}

/** The places alone, as rows. */
function Rows({ set, look, here, go, moves }: { set: Set; look: Look; here: string; go: (href: string) => void; moves: boolean }) {
  return GROUPS.map((group, index) => <ul key={index}>
    {group.map(({ href, label }) => <li key={href}>
      <button type="button" className={styles.row} aria-current={href === here ? "page" : undefined} onClick={() => go(href)}>
        {look.icon ? <Glyph set={set} name={href as Name} look={look} current={href === here} moves={moves} /> : null}{label}
      </button>
    </li>)}
  </ul>);
}

/** One whole sidebar. Its rows choose where they are, and go nowhere. */
function Sample({ design: { name, look, least }, set, here, go, moves }: { design: Design; set: Set; here: string; go: (href: string) => void; moves: boolean }) {
  const account = useCurrentAccount();
  const who = account?.display_name || account?.id || "You";
  return <div className={styles.sidebar} role="group" aria-label={`Sidebar, ${name}`} style={vars(look)} data-mark={look.mark} data-pale={look.pale ? "" : undefined}>
    {least
      ? <div className={styles.add}>
          <button type="button" className={styles.row}><Glyph set={set} name="add" look={look} moves={moves} />New</button>
          <button type="button" className={styles.row} aria-label="Upload"><Glyph set={set} name="upload" look={look} moves={moves} /></button>
        </div>
      : <div className={pill.pill} data-look="white">
          <Button size="sm" className={pill.half}><Glyph set={set} name="add" look={PILL} moves={moves} />New</Button>
          <Button size="sm" className={pill.half}><Glyph set={set} name="upload" look={PILL} moves={moves} />Upload</Button>
        </div>}
    <Rows set={set} look={look} here={here} go={go} moves={moves} />
    <div className={styles.foot}>
      <button type="button" className={`${styles.row} ${styles.account}`}>
        <Avatar name={who} src={account?.pfp_url ?? undefined} size="xs" aria-hidden="true" /><span>{who}</span>
        {least ? null : <ChevronsUpDown size={16} strokeWidth={2} aria-hidden="true" />}
      </button>
      {least ? null : <div className={styles.sites}>{["Docs", "Apps", "Accounts"].map(site => <Button key={site} size="xs" variant="soft">{site}</Button>)}</div>}
    </div>
  </div>;
}

/** The look on the real sidebar, for as long as this page is open. This page has no row of its own, so My files stands in
 *  as the current one. */
function onTheRealOne({ size, weight, current, icon, line, mark, pale }: Look, set: Set) {
  const row = "aside [data-nav-item]", marker = { strong: "var(--surface-pressed)", soft: "color-mix(in oklab, var(--surface-pressed) 55%, var(--canvas))", none: "transparent" }[mark];
  return `${row} { font-size: ${size}px !important; }
${row} { font-weight: ${weight} !important; ${pale ? "color: var(--text-muted);" : ""} }
${row}[href="/files"] { background: ${marker}; font-weight: ${current} !important; color: var(--foreground); }
${row} svg { width: ${icon}px !important; height: ${icon}px !important; }
${row} svg.lucide { ${set === "lucide" ? `stroke-width: ${icon ? line * 24 / icon : 0}px;` : "display: none;"} }
${pale ? `${row}:not([href="/files"]) svg { color: var(--text-muted); }` : ""}
${icon ? "" : `${row} > :first-child { display: none; }`}`;
}

/** Kubai's icons in the real rows, where Lucide's are hidden meanwhile. */
function RealIcons({ set, look, moves }: { set: Set; look: Look; moves: boolean }) {
  const [rows, setRows] = useState<{ href: Name; box: Element }[]>([]);
  useEffect(() => {
    const found = [...document.querySelectorAll("aside [data-nav-item]")].map(row => ({ href: row.getAttribute("href") as Name, box: row.firstElementChild! }));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the rows are the shell's, so they are found once it is drawn
    setRows(found.filter(({ href, box }) => href in Line.PLACES && box));
  }, []);
  return rows.map(({ href, box }) => createPortal(<Glyph set={set} name={href} look={look} current={href === "/files"} moves={moves} />, box, href));
}

export function SidebarTypeOptions() {
  const [here, setHere] = useState("/files");
  const [from, setFrom] = useState(2);
  const [look, setLook] = useState(DESIGNS[2]!.look);
  const [real, setReal] = useState(false);
  const [set, setSet] = useState<Set>("lucide");
  const [moves, setMoves] = useState(false);
  const change = (part: Partial<Look>) => setLook(was => ({ ...was, ...part }));
  const pixels = (value: number) => `${+value.toFixed(1)}px`;
  return <div className={styles.options}>
    {real ? <style>{onTheRealOne(look, set)}</style> : null}
    {real && look.icon && set !== "lucide" ? <RealIcons set={set} look={look} moves={moves} /> : null}
    <section className={styles.icons} aria-label="Icons">
      <div><h2>Icons</h2><p>Each set at B’s sizes. The one you choose is in every version below, except Before.</p></div>
      <Switch label="Move when a row is hovered (Kubai only)" checked={moves} onCheckedChange={setMoves} />
      <div className={styles.sets}>{SETS.map(({ value, label, about }) => <section key={value} aria-label={label}>
        <h3>{label}</h3><p>{about}</p>
        <div className={styles.sidebar} data-rows="" data-mark="soft" style={vars(DESIGNS[2]!.look)} role="group" aria-label={`Rows, ${label}`}><Rows set={value} look={DESIGNS[2]!.look} here={here} go={setHere} moves={moves} /></div>
        <Button size="xs" variant={value === set ? "primary" : "secondary"} aria-pressed={value === set} aria-label={`Use ${label}`} onClick={() => setSet(value)}>{value === set ? "Used below" : "Use this"}</Button>
      </section>)}</div>
    </section>
    <div className={styles.designs}>{DESIGNS.map((design, index) => <section key={design.name} aria-label={design.name}>
      <h2>{design.name}</h2><p>{design.about}</p>
      <Sample design={design} set={index ? set : "lucide"} here={here} go={setHere} moves={moves} />
      <Button size="xs" variant="secondary" aria-label={`Tune ${design.name}`} onClick={() => { setFrom(index); setLook(design.look); document.getElementById("tune")?.scrollIntoView({ block: "start", behavior: "smooth" }); }}>Tune this</Button>
    </section>)}</div>
    <section id="tune" className={styles.tune} aria-label="Tune">
      <div><h2>Yours</h2><p>From {DESIGNS[from]!.name}</p><Sample design={{ ...DESIGNS[from]!, name: "Yours", look }} set={set} here={here} go={setHere} moves={moves} /></div>
      <div className={styles.controls}>
        <Switch label="Show on the real sidebar" checked={real} onCheckedChange={setReal} />
        <Slider label="Words" min={13} max={17} step={1} value={look.size} format={pixels} showValue onValueChange={size => change({ size })} />
        <Slider label="Word weight" min={300} max={600} step={50} value={look.weight} showValue onValueChange={weight => change({ weight })} />
        <Slider label="Current page’s weight" min={300} max={700} step={50} value={look.current} showValue onValueChange={current => change({ current })} />
        <Slider label="Icons" min={14} max={20} step={1} value={look.icon || 14} format={pixels} showValue disabled={!look.icon} onValueChange={icon => change({ icon })} />
        <Slider label="Icon line" min={0.8} max={2} step={0.1} value={look.line} format={pixels} showValue disabled={!look.icon || set === "duotone"} onValueChange={line => change({ line })} />
        <Switch label="Show icons" checked={look.icon > 0} onCheckedChange={on => change({ icon: on ? (look.size > 14 ? 18 : 16) : 0 })} />
        <Switch label="Paler rows" checked={look.pale} onCheckedChange={pale => change({ pale })} />
        <div><p>Behind the current page</p><SegmentedControl label="Behind the current page" value={look.mark} onValueChange={mark => change({ mark: mark as Mark })} options={[{ value: "strong", label: "Grey" }, { value: "soft", label: "Light grey" }, { value: "none", label: "Nothing" }]} /></div>
      </div>
    </section>
  </div>;
}
