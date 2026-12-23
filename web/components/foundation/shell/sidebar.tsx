"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import { HardDrive } from "lucide-react";
import { Badge } from "@teamofsilicons/silicon-ui/badge";
import { ButtonLink } from "@teamofsilicons/silicon-ui/button-link";
import { NavItem, NavList, NavSection } from "@teamofsilicons/silicon-ui/nav-list";
import { drivesQuery } from "@/components/briefcase/drives-query";
import { resolveDrive } from "@/lib/briefcase/directory";
import { useCurrentAccount } from "@/lib/client/accounts";
import { appConfig, type NavItem as Destination } from "@/lib/app.config";
import { api } from "@/lib/client/api";
import { navItemFor } from "@/lib/navigation";
import { DriveSwitcher } from "./drive-switcher";
import styles from "./sidebar.module.css";

const groups: { label: string; hrefs: string[] }[] = [
  { label: "Browse", hrefs: ["/files", "/recent", "/shared"] },
  { label: "Collaboration", hrefs: ["/silicons", "/share-review", "/inbox"] },
  { label: "Manage", hrefs: ["/contacts", "/organizations", "/bin", "/settings"] },
];

export function Sidebar() {
  const pathname = usePathname();
  const drive = useSearchParams().get("drive") || "";
  const account = useCurrentAccount();
  // FileBrowser and DriveSwitcher share this query, so the sidebar can mark the managed drive page immediately.
  const uuid = account?.uuid ?? "";
  const drives = useQuery({ ...drivesQuery(uuid), enabled: false });
  const section = pathname === "/files" ? resolveDrive(drives.data?.items, drive, uuid, account?.id).section : pathname;
  const active = section ? navItemFor(section) : null;
  const { closeMenu } = useAppShell();
  // Keep the notifications page's data separate while that page hydrates.
  const inbox = useQuery({ queryKey: ["notifications-unread"], queryFn: () => api.get<{ unread_count: number }>("/v1/notifications"), refetchInterval: 60_000 });
  const unread = inbox.isError ? undefined : inbox.data?.unread_count;

  function row(item: Destination) {
    const Icon = item.icon;
    return (
      <NavItem
        key={item.href}
        href={item.href}
        icon={<Icon strokeWidth={2} aria-hidden="true" />}
        active={item.href === active?.href}
        trailing={item.href === "/inbox" && unread && unread > 0 ? <Badge tone="warning" size="sm" aria-label={`${unread} unread`}>{unread}</Badge> : undefined}
      >
        {item.label}
      </NavItem>
    );
  }

  return (
    <NavList label={appConfig.name} className={styles.navigation} onNavigate={closeMenu}>
      <NavSection label="Drive" icon={<HardDrive size={16} strokeWidth={2} aria-hidden="true" />}>
        <DriveSwitcher />
      </NavSection>
      {groups.map(group => (
        <NavSection key={group.label} label={group.label}>
          {group.hrefs.map(href => {
            const item = appConfig.nav.find(destination => destination.href === href);
            return item ? row(item) : null;
          })}
        </NavSection>
      ))}
    </NavList>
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
