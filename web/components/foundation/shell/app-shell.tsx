"use client";

/** The workspace uses Silicon UI's frame. Briefcase owns the destinations, account actions and shortcuts. */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ViewTransition, useCallback, useEffect, type ReactNode } from "react";
import { ArrowLeftRight, Bell, BookOpen, Bot, CircleUserRound, LogOut, UserRoundPlus } from "lucide-react";
import { AppShell as SiliconShell, useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import { BRAND_NAME, Wordmark } from "@/components/foundation/brand/app-mark";
import { SkipLink } from "@/components/foundation/layout/layout";
import { NotificationsBell, openNotifications } from "@/components/briefcase/inbox";
import { useSilicons } from "@/components/briefcase/drives-query";
import { briefcaseHref, siliconLine, siliconName } from "@/lib/briefcase/directory";
import type { Drive } from "@/lib/briefcase/types";
import type { SessionAccount } from "@/lib/account";
import { appConfig } from "@/lib/app.config";
import { CurrentAccountProvider, SignInEnded, addAccount, switchAccount, useSignedInAccounts } from "@/lib/client/accounts";
import { useSignOut } from "@/lib/client/session";
import { useCommandPaletteOpen, useCommands, type ShellCommand } from "@/lib/commands";
import { navigationType, navItemFor } from "@/lib/navigation";
import { notifyError } from "@/lib/notify";
import { ProfileMenu, accountLine } from "./profile-menu";
import { openSearch, SearchBar, SearchDialog, SearchIconButton } from "./search";
import { Sidebar, SiteLinks } from "./sidebar";
import styles from "./shell.module.css";

/** True when the event target is a text field, so global shortcuts never steal keys from typing. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === "TEXTAREA" || target.tagName === "SELECT") return true;
  if (target.tagName !== "INPUT") return false;
  return !["button", "checkbox", "radio", "submit", "reset", "range", "color", "file"].includes((target as HTMLInputElement).type);
}

const PAGE_CLASSES = { "nav-forward": "page-forward", "nav-back": "page-back", "nav-fade": "page-fade", default: "page-fade" };

/** Under 900px Silicon UI's own top bar holds the brand, Search and the bell beside its menu button. From 900px ours does, so the
 *  sidebar's copy is an empty marker and shell.module.css closes its row. */
function PhoneBar({ silicon, children }: { silicon?: Drive; children: ReactNode }) {
  return useAppShell().place === "sidebar" ? <span data-brand-in-top-bar="" /> : <div className={styles.phoneBar}>{children}<div className={styles.phoneActions}><SearchIconButton /><NotificationsBell key={silicon?.owner.uuid} silicon={silicon} /></div></div>;
}

export interface AppShellProps {
  account: SessionAccount;
  /** Silicon Accounts' public origin: "Your Account" opens it. */
  accountsUrl: string;
  /** The drives this account opens, when the server could read them. */
  drives?: { items: Drive[] };
  children: ReactNode;
}

export function AppShell({ account, accountsUrl, drives, children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { signOut, pending: signingOut } = useSignOut();
  const paletteOpen = useCommandPaletteOpen();
  // Fetched when the palette opens, not while a page hydrates (lib/client/accounts.ts).
  const { accounts } = useSignedInAccounts(paletteOpen);
  const pageCommands = useCommands();
  const { silicons, open: silicon } = useSilicons(account.uuid, drives);
  const section = navItemFor(pathname);

  /** Every navigation the shell starts moves inside a page transition whose direction follows the sidebar. */
  const go = useCallback((href: string) => {
    if (href === window.location.pathname + window.location.search) return;
    router.push(href, { transitionTypes: [navigationType(window.location.pathname, href)] });
  }, [router]);

  // From 900px the page box is the scroller, not the window, so a new page starts at its top.
  useEffect(() => {
    document.getElementById("main")?.scrollTo({ top: 0 });
  }, [pathname]);

  const doSignOut = useCallback(async () => {
    try {
      await signOut();
    } catch (failure) {
      notifyError(failure, "Couldn’t sign out");
    }
  }, [signOut]);

  const openAccount = useCallback(() => void window.open(accountsUrl, "_blank", "noopener"), [accountsUrl]);

  const commands: ShellCommand[] = [
    ...pageCommands,
    ...appConfig.nav.map(item => {
      const Icon = item.icon;
      return { id: `go.${item.href}`, label: item.label, group: "Go to", shortcut: item.shortcut, icon: <Icon size={16} strokeWidth={2} />, keywords: item.keywords, run: () => go(briefcaseHref(item.href, silicon)) };
    }),
    // After Search has closed, or its closing would take focus back from the popover.
    { id: "go.notifications", label: "Notifications", group: "Go to", shortcut: "8", icon: <Bell size={16} strokeWidth={2} />, keywords: ["inbox", "unread"], run: () => void setTimeout(openNotifications, 200) },
    { id: "go.docs", label: `${appConfig.name} Docs`, description: "Opens in a new tab", group: "Other sites", icon: <BookOpen size={16} strokeWidth={2} />, keywords: ["docs", "help", "guide"], run: () => void window.open(appConfig.links.docs, "_blank", "noopener") },
    { id: "go.account", label: "Your Account", description: "Silicon Accounts, in a new tab", group: "Other sites", icon: <CircleUserRound size={16} strokeWidth={2} />, keywords: ["account", "profile", "photo"], run: openAccount },
    ...accounts.filter(item => !item.current).map(other => ({
      id: `account.switch.${other.uuid}`, label: `Switch to ${other.display_name}`, description: accountLine(other), group: "Account", icon: <ArrowLeftRight size={16} strokeWidth={2} />,
      keywords: ["switch", "account", "work", "personal", "organization", other.id, ...(other.org ? [other.org.name] : [])],
      run: () => void switchAccount(other.uuid).catch(error => notifyError(error, error instanceof SignInEnded ? "You’re signed out of that account" : "Couldn’t switch accounts")),
    })),
    ...silicons.filter(item => item !== silicon).map(item => ({
      id: `account.silicon.${item.owner.uuid}`, label: `Open ${siliconName(item)}’s Briefcase`, description: siliconLine(item), group: "Account", icon: <Bot size={16} strokeWidth={2} />,
      keywords: ["switch", "silicon", "drive"], run: () => go(briefcaseHref("/files", item)),
    })),
    { id: "account.add", label: "Add Another Account", description: "A personal or work account", group: "Account", icon: <UserRoundPlus size={16} strokeWidth={2} />, keywords: ["work", "personal", "organization", "switch", "sign in"], run: addAccount },
    { id: "account.signout", label: "Sign Out", description: `Sign this browser out of ${appConfig.name}`, group: "Account", icon: <LogOut size={16} strokeWidth={2} />, keywords: ["logout", "log out", "sign out"], run: () => void doSignOut() },
  ];

  // Search handles ⌘K and Silicon UI ⌘B. / and number keys belong to Briefcase unless a field or layer is active.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.repeat || paletteOpen || isTypingTarget(event.target)) return;
      const layers = document.querySelectorAll(":is([role='dialog']:not([aria-modal='false']), [role='alertdialog'], [role='menu'], [role='listbox'], :popover-open)");
      if ([...layers].some(layer => layer.getClientRects().length > 0)) return;
      if (event.key === "8") return openNotifications();
      if (event.key === "/") { event.preventDefault(); return openSearch(); }
      const destination = appConfig.nav.find(item => item.shortcut === event.key);
      if (!destination) return;
      event.preventDefault();
      go(briefcaseHref(destination.href, silicon));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [go, paletteOpen, silicon]);

  const home = (
    <Link href={appConfig.home} aria-label={`${BRAND_NAME}, home`} data-sq="surface" className={styles.brand} transitionTypes={[navigationType(pathname, appConfig.home)]}>
      <Wordmark />
    </Link>
  );

  return (
    <CurrentAccountProvider value={account}>
      <div className={styles.frame}>
        <SkipLink href="#main" />
        <header className={styles.topBar}>
          <div className={styles.topBrand}>{home}</div>
          <SearchBar accountUuid={account.uuid} commands={commands} go={go} />
          <div className={styles.topEnd}><NotificationsBell key={silicon?.owner.uuid} silicon={silicon} /></div>
        </header>
        <SiliconShell
          className={styles.workspace}
          skipLabel="Skip the sidebar"
          brand={<PhoneBar silicon={silicon}>{home}</PhoneBar>}
          rail
          defaultStep={0}
          storageKey={`${appConfig.appId}.sidebar-step`}
          sidebarLabel={`${appConfig.name} sidebar`}
          menuLabel={`${appConfig.name} sections`}
          nav={<Sidebar />}
          account={<ProfileMenu account={account} accountsUrl={accountsUrl} onSignOut={doSignOut} signingOut={signingOut} />}
          links={<SiteLinks accountsUrl={accountsUrl} />}
        >
          <ViewTransition key={section?.href ?? pathname} enter={PAGE_CLASSES} exit={PAGE_CLASSES} default="none">
            <div className={styles.page}>{children}</div>
          </ViewTransition>
        </SiliconShell>
        <SearchDialog accountUuid={account.uuid} commands={commands} go={go} />
      </div>
    </CurrentAccountProvider>
  );
}
