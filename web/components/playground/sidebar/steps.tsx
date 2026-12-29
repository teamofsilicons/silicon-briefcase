"use client";

/** From the sidebar as it was towards one as calm as Google Drive's (28 December 2026), one change more in each: first the order,
 *  the space and the ink, then one button to add things, then less at the bottom. Rows choose where they are and go nowhere. */
import { useState, type CSSProperties } from "react";
import { ChevronsUpDown, FolderPlus, Plus, Upload } from "lucide-react";
import { AccountMenuItem } from "@teamofsilicons/silicon-ui/account-menu";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { Button } from "@teamofsilicons/silicon-ui/button";
import menu from "@/components/briefcase/entry-actions.module.css";
import pill from "@/components/foundation/shell/split-pill.module.css";
import { PLACES } from "@/components/playground/sidebar-type/kubai-line";
import { appConfig } from "@/lib/app.config";
import { useCurrentAccount } from "@/lib/client/accounts";
import styles from "./steps.module.css";

const NOW = [["/files", "/shared", "/recent"], ["/contacts", "/organizations", "/silicons", "/bin", "/settings"]];
/** Files, then people, then what is rarely needed. */
const SORTED = [["/files", "/recent", "/shared"], ["/contacts", "/organizations", "/silicons"], ["/bin", "/settings"]];

type Step = { name: string; about: string; groups: string[][]; calm?: boolean; one?: boolean; bare?: boolean };
const STEPS: Step[] = [
  { name: "Before", about: "Eight places in two groups, 3 and 5.", groups: NOW },
  { name: "1. Sorted", about: "Three groups: files, people, the rest. Darker words, clearer icons, more space around both.", groups: SORTED, calm: true },
  { name: "2. One button", about: "1, with one New button. New folder and Upload files are in its menu.", groups: SORTED, calm: true, one: true },
  { name: "3. Less below", about: "2, with Docs, Apps and Accounts moved into the account menu, and a solid icon for the page you are on.", groups: SORTED, calm: true, one: true, bare: true },
];

function NewButton({ id }: { id: string }) {
  const anchor = `--${id}`;
  return <>
    <Button variant="secondary" className={styles.new} popoverTarget={id} aria-haspopup="dialog" style={{ anchorName: anchor } as CSSProperties}><Plus size={18} strokeWidth={2} aria-hidden="true" />New</Button>
    <div id={id} popover="auto" role="dialog" aria-label="New" className={`${menu.menu} ${styles.menu}`} style={{ positionAnchor: anchor } as CSSProperties} onClick={event => event.currentTarget.hidePopover()}>
      <AccountMenuItem icon={<FolderPlus size={16} strokeWidth={2} aria-hidden="true" />}>New folder</AccountMenuItem>
      <AccountMenuItem icon={<Upload size={16} strokeWidth={2} aria-hidden="true" />}>Upload files</AccountMenuItem>
    </div>
  </>;
}

function Sample({ step, here, go }: { step: Step; here: string; go: (href: string) => void }) {
  const account = useCurrentAccount();
  const who = account?.display_name || account?.id || "You";
  return <div className={styles.sidebar} data-calm={step.calm ? "" : undefined} role="group" aria-label={`Sidebar, ${step.name}`}>
    {step.one ? <NewButton id={`new-${step.name[0]}`} /> : <div className={pill.pill} data-look="white">
      <Button size="sm" className={pill.half}><Plus size={16} strokeWidth={2.25} aria-hidden="true" />New</Button>
      <Button size="sm" className={pill.half}><Upload size={16} strokeWidth={2.25} aria-hidden="true" />Upload</Button>
    </div>}
    {step.groups.map(group => <ul key={group[0]}>{group.map(href => {
      const item = appConfig.nav.find(place => place.href === href)!, current = href === here;
      const Solid = PLACES[href as keyof typeof PLACES];
      return <li key={href}><button type="button" className={styles.row} aria-current={current ? "page" : undefined} onClick={() => go(href)}>
        {step.bare && current ? <Solid size={18} variant="fill" trigger="none" /> : <item.icon size={step.calm ? 18 : 16} strokeWidth={step.calm ? 2 : 1.8} aria-hidden="true" />}{item.label}
      </button></li>;
    })}</ul>)}
    <div className={styles.foot}>
      <button type="button" className={`${styles.row} ${styles.account}`}><Avatar name={who} src={account?.pfp_url ?? undefined} size="xs" aria-hidden="true" /><span>{who}</span><ChevronsUpDown size={16} strokeWidth={2} aria-hidden="true" /></button>
      {step.bare ? null : <div className={styles.sites}>{["Docs", "Apps", "Accounts"].map(site => <Button key={site} size="xs" variant="soft">{site}</Button>)}</div>}
    </div>
  </div>;
}

export function SidebarSteps() {
  const [here, setHere] = useState("/files");
  return <div className={styles.steps}>{STEPS.map(step => <section key={step.name} aria-label={step.name}><h2>{step.name}</h2><p>{step.about}</p><Sample step={step} here={here} go={setHere} /></section>)}</div>;
}
