"use client";

import { Ellipsis } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import { Badge } from "@teamofsilicons/silicon-ui/badge";
import { ButtonLink } from "@teamofsilicons/silicon-ui/button-link";
import { NavItem, NavList, NavSection } from "@teamofsilicons/silicon-ui/nav-list";
import { drivesQuery } from "@/components/briefcase/drives-query";
import { resolveDrive } from "@/lib/briefcase/directory";
import { useCurrentAccount } from "@/lib/client/accounts";
import { appConfig, type NavItem as Destination } from "@/lib/app.config";
import { api } from "@/lib/client/api";
import { navItemFor } from "@/lib/navigation";

export function Sidebar() {
  const pathname = usePathname();
  const drive = useSearchParams().get("drive") || "";
  const account = useCurrentAccount();
  // FileBrowser fetches the drives. Both the sidebar and the phone menu only read its cache.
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
    <NavList label={appConfig.name} onNavigate={closeMenu}>
      {appConfig.nav.filter(item => !item.secondary).map(row)}
      <NavSection
        key={active?.secondary ? active.href : "primary"}
        label="More"
        icon={<Ellipsis aria-hidden="true" />}
        collapsible
        defaultOpen={!!active?.secondary}
      >
        {appConfig.nav.filter(item => item.secondary).map(row)}
      </NavSection>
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
