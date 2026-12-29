"use client";

/**
 * The workspace's sidebar (web/DESIGN.md, Navigation): add something, then your files, your people, and the rest.
 * A Silicon has its own Briefcase, with the same sidebar. The account menu and My Silicons switch to it, not rows here.
 * Earlier and other arrangements are kept at /playground/sidebar in development.
 */
import { usePathname, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import { ButtonLink } from "@teamofsilicons/silicon-ui/button-link";
import { NavItem, NavList, NavSection } from "@teamofsilicons/silicon-ui/nav-list";
import { drivesQuery, useSilicons } from "@/components/briefcase/drives-query";
import type { FileMode } from "@/components/briefcase/directory-view";
import { useLoadAhead } from "@/components/briefcase/files-query";
import { briefcaseHref, driveContext, resolveDrive, siliconName } from "@/lib/briefcase/directory";
import type { Drive } from "@/lib/briefcase/types";
import { useCurrentAccount } from "@/lib/client/accounts";
import { appConfig } from "@/lib/app.config";
import { navItemFor } from "@/lib/navigation";
import { NAV_ICONS } from "./nav-icons";
import { SplitPill } from "./split-pill";
import styles from "./shell.module.css";

/** Where the person is in their own Briefcase. */
export function useSidebar() {
  const pathname = usePathname();
  const params = useSearchParams();
  const account = useCurrentAccount();
  const uuid = account?.uuid ?? "";
  const drives = useQuery({ ...drivesQuery(uuid), enabled: false });
  const { open } = useSilicons(uuid);
  const page = pathname === "/files" ? resolveDrive(drives.data?.items, params.get("drive") || "", uuid, account?.id).section : pathname;
  return {
    silicon: open,
    current: page ? navItemFor(page)?.href : undefined,
  };
}

/** One destination of lib/app.config.ts, in your Briefcase or a Silicon's. Rows are functions, not components:
 *  NavSection looks for NavItems with icons among its children to draw them as icons when the sidebar is folded. */
export function pageRow(href: string, { current, silicon, label, onRest }: { current?: string; silicon?: Drive; label?: string; onRest?: (href: string, silicon?: Drive) => void }) {
  const item = appConfig.nav.find(destination => destination.href === href)!;
  const Icon = NAV_ICONS[href as keyof typeof NAV_ICONS];
  return (
    <NavItem
      key={href}
      href={briefcaseHref(href, silicon)}
      icon={<Icon size={20} variant="fill" trigger="none" />}
      active={href === current}
      onIntent={onRest && (() => onRest(href, silicon))}
    >
      {label ?? item.label}
    </NavItem>
  );
}

const FILE_PAGES: Record<string, FileMode> = { "/files": "files", "/shared": "shared", "/recent": "recent", "/bin": "bin" };

/** A file page someone is about to open starts loading its files. A Silicon's Shared page is not one of them. */
function useRest() {
  const loadAhead = useLoadAhead();
  return (href: string, silicon?: Drive) => {
    const mode = silicon && href === "/shared" ? undefined : FILE_PAGES[href];
    loadAhead(mode && { mode, drive: silicon?.owner.uuid });
  };
}

export function Sidebar() {
  const { silicon, current } = useSidebar();
  const pathname = usePathname();
  const { closeMenu } = useAppShell();
  const onRest = useRest();
  if (silicon) {
    const row = (href: string, label?: string) => pageRow(href, { current: pathname, silicon, label, onRest });
    return (
      <div>
        <SplitPill />
        <NavList key={silicon.owner.uuid} label={appConfig.name} className={styles.rows} onNavigate={closeMenu}>
          <NavItem href="/files" icon={<ArrowLeft strokeWidth={2} aria-hidden="true" />}>Back to my files</NavItem>
          <NavSection label="Files">{row("/files", driveContext(silicon, false, false).title)}{row("/recent")}{row("/shared", `Shared with ${siliconName(silicon)}`)}</NavSection>
          <NavSection label="People">{["/contacts", "/organizations"].map(href => row(href))}</NavSection>
          <NavSection label="More">{["/bin", "/settings"].map(href => row(href))}</NavSection>
        </NavList>
      </div>
    );
  }
  const row = (href: string) => pageRow(href, { current, onRest });
  return (
    <div>
      <SplitPill />
      <NavList label={appConfig.name} className={styles.rows} onNavigate={closeMenu}>
        <NavSection label="Files">{["/files", "/recent", "/shared"].map(row)}</NavSection>
        <NavSection label="People">{["/contacts", "/organizations", "/silicons"].map(row)}</NavSection>
        <NavSection label="More">{["/bin", "/settings"].map(row)}</NavSection>
      </NavList>
    </div>
  );
}

export function SiteLinks({ accountsUrl }: { accountsUrl: string }) {
  const { closeMenu } = useAppShell();
  const sites = [
    { label: "Docs", href: appConfig.links.docs },
    { label: "Apps", href: appConfig.links.store },
    { label: "Accounts", href: accountsUrl },
  ];
  return sites.map(site => (
    <ButtonLink key={site.label} href={site.href} variant="soft" size="xs" target="_blank" rel="noopener" onClick={closeMenu}>
      {site.label}
      <span className="sr-only"> (opens in a new tab)</span>
    </ButtonLink>
  ));
}
