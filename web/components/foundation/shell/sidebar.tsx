"use client";

import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import { Badge } from "@teamofsilicons/silicon-ui/badge";
import { ButtonLink } from "@teamofsilicons/silicon-ui/button-link";
import { NavItem, NavList } from "@teamofsilicons/silicon-ui/nav-list";
import { appConfig } from "@/lib/app.config";
import { api } from "@/lib/client/api";
import { navItemFor } from "@/lib/navigation";

export function Sidebar() {
  const active = navItemFor(usePathname());
  const { closeMenu } = useAppShell();
  // Keep the notifications page's data separate while that page hydrates.
  const inbox = useQuery({ queryKey: ["notifications-unread"], queryFn: () => api.get<{ unread_count: number }>("/v1/notifications"), refetchInterval: 60_000 });
  const unread = inbox.data?.unread_count ?? 0;

  return (
    <NavList label={appConfig.name} onNavigate={closeMenu}>
      {appConfig.nav.map(item => {
        const Icon = item.icon;
        const count = item.href === "/inbox" ? unread : 0;
        return (
          <NavItem
            key={item.href}
            href={item.href}
            icon={<Icon strokeWidth={2} aria-hidden="true" />}
            active={item.href === active?.href}
            trailing={count > 0 ? <Badge tone="warning" size="sm" aria-label={`${count} unread`}>{count}</Badge> : undefined}
          >
            {item.label}
          </NavItem>
        );
      })}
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
