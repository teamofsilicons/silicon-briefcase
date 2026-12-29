"use client";

/** The sidebar's list alone (28 December 2026): the same places, and only the icons, the words' weight and the two inks differ.
 *  In Drive the icon is larger and heavier than its word and both are near black; in ours they are one grey. */
import { useState, type CSSProperties } from "react";
import * as Duo from "@/components/playground/sidebar-type/kubai-duotone";
import { PLACES } from "@/components/playground/sidebar-type/kubai-line";
import { appConfig } from "@/lib/app.config";
import styles from "./steps.module.css";

type Place = keyof typeof Duo.PLACES;
const NOW = [["/files", "/shared", "/recent"], ["/contacts", "/organizations", "/silicons", "/bin", "/settings"]];
const SORTED = [["/files", "/recent", "/shared"], ["/contacts", "/organizations", "/silicons"], ["/bin", "/settings"]];

/** `line` is the icon's line as drawn, in pixels. `here` is the look of the current page's icon. */
type Look = { name: string; about: string; icon: number; line: number; set: "lucide" | "solid" | "duotone"; here?: "solid"; weight: number; words: string; marks: string; now?: boolean };
const INK = "var(--foreground)", GREY = "var(--text-secondary)", PALE = "var(--text-muted)";
const LOOKS: Look[] = [
  { name: "Before", about: "Small thin icons and words, both the same grey.", icon: 16, line: 1.2, set: "lucide", weight: 400, words: GREY, marks: GREY, now: true },
  { name: "A. Like Drive", about: "Larger, bolder icons. Icons and words both near black.", icon: 20, line: 1.7, set: "lucide", here: "solid", weight: 400, words: INK, marks: INK },
  { name: "B. Dark words, grey icons", about: "The words are read first. The icons stand back.", icon: 20, line: 1.5, set: "lucide", here: "solid", weight: 400, words: INK, marks: PALE },
  { name: "C. Medium words", about: "B, with every word a step heavier.", icon: 20, line: 1.6, set: "lucide", here: "solid", weight: 500, words: INK, marks: PALE },
  { name: "D. Solid icons", about: "In use. Filled shapes in grey, with dark words.", icon: 20, line: 1.5, set: "solid", weight: 400, words: INK, marks: PALE },
  { name: "E. Two-tone icons", about: "The same kind of icon as your files and Settings.", icon: 20, line: 1.5, set: "duotone", weight: 400, words: INK, marks: GREY },
];

function Icon({ look, place, current }: { look: Look; place: Place; current: boolean }) {
  if (look.set === "duotone") { const Two = Duo.PLACES[place]; return <Two size={look.icon} trigger="none" />; }
  if (look.set === "solid" || (look.here && current)) { const Solid = PLACES[place]; return <Solid size={look.icon} variant="fill" trigger="none" />; }
  const Line = appConfig.nav.find(item => item.href === place)!.icon;
  return <Line size={look.icon} strokeWidth={look.line * 24 / look.icon} aria-hidden="true" />;
}

export function SidebarRows() {
  const [here, setHere] = useState("/files");
  return <div className={styles.steps}>{LOOKS.map(look => <section key={look.name} aria-label={look.name}>
    <h2>{look.name}</h2><p>{look.about}</p>
    <div className={`${styles.sidebar} ${styles.list}`} data-calm={look.now ? undefined : ""} role="group" aria-label={`List, ${look.name}`} style={{ "--weight": look.weight, "--words": look.words, "--marks": look.marks } as CSSProperties}>
      {(look.now ? NOW : SORTED).map(group => <ul key={group[0]}>{group.map(href => <li key={href}>
        <button type="button" className={styles.row} aria-current={href === here ? "page" : undefined} onClick={() => setHere(href)}><Icon look={look} place={href as Place} current={href === here} />{appConfig.nav.find(item => item.href === href)!.label}</button>
      </li>)}</ul>)}
    </div>
  </section>)}</div>;
}
