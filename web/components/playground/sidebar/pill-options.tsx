"use client";

/** New and Upload over the rows they sit above: the split pill in each look, the first in use, then Silicon UI's ButtonGroup. */
import type { ReactNode } from "react";
import { NavList, NavSection } from "@teamofsilicons/silicon-ui/nav-list";
import { pageRow } from "@/components/foundation/shell/sidebar";
import { SplitPill, type PillLook } from "@/components/foundation/shell/split-pill";
import { AddFiles } from "./button-group";
import shell from "@/components/foundation/shell/shell.module.css";
import styles from "./options.module.css";

const LOOKS: { look: PillLook; name: string }[] = [
  { look: "white", name: "1 · White, in use" },
  { look: "ink", name: "2 · White, blue icons" },
  { look: "tint", name: "3 · Pale blue" },
  { look: "calm", name: "4 · Flat blue" },
  { look: "grey", name: "5 · Grey, like search" },
  { look: "line", name: "6 · Only a line" },
  { look: "blue", name: "0 · Before, raised blue" },
];

const OPTIONS: { name: string; control: ReactNode }[] = [
  ...LOOKS.map(({ look, name }) => ({ name, control: <SplitPill look={look} /> })),
  { name: "Silicon UI outline", control: <AddFiles /> },
  { name: "Silicon UI solid", control: <AddFiles variant="solid" /> },
];

export function PillOptions() {
  return (
    <div className={styles.options}>
      {OPTIONS.map(({ name, control }) => (
        <section key={name} aria-label={name}>
          <h2>{name}</h2>
          <div className={styles.frame}>
            {control}
            <NavList label={name} className={shell.rows}><NavSection label="Files">{["/files", "/shared"].map(href => pageRow(href, { current: "/files" }))}</NavSection></NavList>
          </div>
        </section>
      ))}
    </div>
  );
}
