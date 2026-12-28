"use client";

/** Sidebar arrangements to compare: the list alone (rows.tsx), the whole of it (steps.tsx), then earlier ones, with this account's own drives. Notifications and
 *  Share review were rows in all of them until 26 December 2026. */
import { Bot, FolderPlus, HardDrive, Upload } from "lucide-react";
import { NavItem, NavList, NavSection } from "@teamofsilicons/silicon-ui/nav-list";
import { pageRow, Sidebar, useSidebar } from "@/components/foundation/shell/sidebar";
import { SplitPill, useCreateHref } from "@/components/foundation/shell/split-pill";
import { useSilicons } from "@/components/briefcase/drives-query";
import { briefcaseHref, driveContext } from "@/lib/briefcase/directory";
import { useCurrentAccount } from "@/lib/client/accounts";
import { DriveSwitcher } from "./drive-switcher";
import { SidebarRows } from "./rows";
import { SidebarSteps } from "./steps";
import before from "./before.module.css";
import styles from "./options.module.css";

/** Up to five Silicons' files as rows, as the two arrangements below had them. */
function useSiliconRows() {
  const { silicons } = useSilicons(useCurrentAccount()?.uuid ?? "");
  return silicons.slice(0, 5).map(drive => (
    <NavItem key={drive.owner.uuid} href={briefcaseHref("/files", drive)} icon={<Bot strokeWidth={2} aria-hidden="true" />}>{driveContext(drive, false, false).title}</NavItem>
  ));
}

/** Every drive in one group: yours, each Silicon's, then what is shared. */
function DrivesFirst() {
  const { current } = useSidebar();
  const siliconRows = useSiliconRows();
  const row = (href: string) => pageRow(href, { current });
  return (
    <div>
      <SplitPill />
      <NavList label="Drives first">
        <NavSection label="Drives">{row("/files")}{siliconRows}{row("/shared")}</NavSection>
        <NavSection label="Activity">{["/recent"].map(row)}</NavSection>
        <NavSection label="Manage">{["/contacts", "/organizations", "/silicons", "/bin", "/settings"].map(row)}</NavSection>
      </NavList>
    </div>
  );
}

/** Your files, then Silicons' drives, what is waiting, and the rest. No captions. */
function MyFilesFirst() {
  const { current } = useSidebar();
  const siliconRows = useSiliconRows();
  const rows = (hrefs: string[]) => hrefs.map(href => pageRow(href, { current }));
  return (
    <div>
      <SplitPill />
      <NavList label="My files first" className={styles.quiet}>
        <NavSection label="Files">{rows(["/files", "/recent", "/shared", "/bin"])}</NavSection>
        {siliconRows.length ? <NavSection label="Silicons’ files">{siliconRows}</NavSection> : null}
        <NavSection label="Manage">{rows(["/contacts", "/organizations", "/silicons", "/settings"])}</NavSection>
      </NavList>
    </div>
  );
}

/** The sidebar until 25 December 2026: a drive switcher, two create rows, then three lined groups. */
function Before() {
  const { current } = useSidebar();
  const createHref = useCreateHref();
  const groups = { Library: ["/files", "/recent", "/shared", "/bin"], Sharing: ["/contacts"], Workspace: ["/silicons", "/organizations", "/settings"] };
  return (
    <NavList label="Before" className={before.navigation}>
      <NavSection label="Drive" icon={<HardDrive size={16} strokeWidth={2} aria-hidden="true" />}><DriveSwitcher /></NavSection>
      <NavSection label="Create">
        <NavItem href={createHref("new-folder")} icon={<FolderPlus strokeWidth={2} aria-hidden="true" />}>New folder</NavItem>
        <NavItem href={createHref("upload")} icon={<Upload strokeWidth={2} aria-hidden="true" />}>Upload files</NavItem>
      </NavSection>
      {Object.entries(groups).map(([label, hrefs]) => <NavSection key={label} label={label}>{hrefs.map(href => pageRow(href, { current }))}</NavSection>)}
    </NavList>
  );
}

export function SidebarOptions() {
  const options = [
    { name: "In use: Silicons in the account menu", Option: Sidebar },
    { name: "Drives first", Option: DrivesFirst },
    { name: "My files first", Option: MyFilesFirst },
    { name: "Before", Option: Before },
  ];
  return <><SidebarRows /><SidebarSteps /><div className={styles.options}>{options.map(({ name, Option }) => <section key={name} aria-label={name}><h2>{name}</h2><div className={styles.frame}><Option /></div></section>)}</div></>;
}
