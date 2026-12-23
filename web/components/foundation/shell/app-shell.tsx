"use client";

/** The workspace uses Silicon UI's frame. Briefcase owns the destinations, account actions and shortcuts. */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ViewTransition, useCallback, useEffect, type ReactNode } from "react";
import { ArrowLeftRight, BookOpen, CircleUserRound, LogOut, UserRoundPlus } from "lucide-react";
import { AppShell as SiliconShell } from "@teamofsilicons/silicon-ui/app-shell";
import { AppMark, BRAND_NAME, Wordmark } from "@/components/foundation/brand/app-mark";
import type { SessionAccount } from "@/lib/account";
import { appConfig } from "@/lib/app.config";
import { CurrentAccountProvider, SignInEnded, addAccount, switchAccount, useSignedInAccounts } from "@/lib/client/accounts";
import { useSignOut } from "@/lib/client/session";
import { setCommandPaletteOpen, useCommandPaletteOpen, useCommands, type ShellCommand } from "@/lib/commands";
import { navigationType, navItemFor } from "@/lib/navigation";
import { notifyError } from "@/lib/notify";
import { ProfileMenu, accountLine } from "./profile-menu";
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

/** The sections' number keys, 1 to 9 down the sidebar. */
const shortcutFor = (index: number) => (index < 9 ? String(index + 1) : undefined);

const PAGE_CLASSES = { "nav-forward": "page-forward", "nav-back": "page-back", "nav-fade": "page-fade", default: "page-fade" };

export interface AppShellProps {
  account: SessionAccount;
  /** Silicon Accounts' public origin: "Your Account" opens it. */
  accountsUrl: string;
  children: ReactNode;
}

export function AppShell({ account, accountsUrl, children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { signOut, pending: signingOut } = useSignOut();
  const paletteOpen = useCommandPaletteOpen();
  // Fetched when the palette opens, not while a page hydrates (lib/client/accounts.ts).
  const { accounts } = useSignedInAccounts(paletteOpen);
  const pageCommands = useCommands();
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
      notifyError(failure, "Could not sign out");
    }
  }, [signOut]);

  const openAccount = useCallback(() => void window.open(accountsUrl, "_blank", "noopener"), [accountsUrl]);

  // Supply the first set of commands during server rendering so the Search row never shifts.
  const commands: ShellCommand[] = [
    ...pageCommands,
    ...appConfig.nav.map((item, index) => {
      const Icon = item.icon;
      return { id: `go.${item.href}`, label: item.label, group: "Go to", shortcut: shortcutFor(index), icon: <Icon size={16} strokeWidth={2} />, keywords: item.keywords, run: () => go(item.href) };
    }),
    { id: "go.docs", label: `${appConfig.name} Docs`, description: "Opens in a new tab", group: "Other sites", icon: <BookOpen size={16} strokeWidth={2} />, keywords: ["docs", "help", "guide"], run: () => void window.open(appConfig.links.docs, "_blank", "noopener") },
    { id: "go.account", label: "Your Account", description: "Silicon Accounts, in a new tab", group: "Other sites", icon: <CircleUserRound size={16} strokeWidth={2} />, keywords: ["account", "profile", "photo"], run: openAccount },
    ...accounts.filter(item => !item.current).map(other => ({
      id: `account.switch.${other.uuid}`, label: `Switch to ${other.display_name}`, description: accountLine(other), group: "Account", icon: <ArrowLeftRight size={16} strokeWidth={2} />,
      keywords: ["switch", "account", "work", "personal", "organization", other.id, ...(other.org ? [other.org.name] : [])],
      run: () => void switchAccount(other.uuid).catch(error => notifyError(error, error instanceof SignInEnded ? "That sign-in has ended" : "Could not switch accounts")),
    })),
    { id: "account.add", label: "Add Another Account", description: "A personal or work account", group: "Account", icon: <UserRoundPlus size={16} strokeWidth={2} />, keywords: ["work", "personal", "organization", "switch", "sign in"], run: addAccount },
    { id: "account.signout", label: "Sign Out", description: `Sign this browser out of ${appConfig.name}`, group: "Account", icon: <LogOut size={16} strokeWidth={2} />, keywords: ["logout", "log out", "sign out"], run: () => void doSignOut() },
  ];

  // Silicon UI handles ⌘K and ⌘B. Number keys belong to Briefcase unless a field or layer is active.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.repeat || paletteOpen || isTypingTarget(event.target)) return;
      const layers = document.querySelectorAll(":is([role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox'], :popover-open)");
      if ([...layers].some(layer => layer.getClientRects().length > 0)) return;
      const index = appConfig.nav.findIndex((_, position) => shortcutFor(position) === event.key);
      if (index < 0) return;
      event.preventDefault();
      go(appConfig.nav[index].href);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [go, paletteOpen]);

  const home = (compact: boolean) => (
    <Link href={appConfig.home} aria-label={`${BRAND_NAME}, home`} data-sq="surface" className={styles.brand} transitionTypes={[navigationType(pathname, appConfig.home)]}>
      {compact ? <AppMark size={18} /> : <Wordmark />}
    </Link>
  );

  return (
    <CurrentAccountProvider value={account}>
      <SiliconShell
        brand={home(false)}
        brandMark={home(true)}
        rail
        storageKey={`${appConfig.appId}.sidebar-step`}
        sidebarLabel={`${appConfig.name} sidebar`}
        menuLabel={`${appConfig.name} sections`}
        nav={<Sidebar />}
        account={<ProfileMenu account={account} accountsUrl={accountsUrl} onSignOut={doSignOut} signingOut={signingOut} />}
        links={<SiteLinks accountsUrl={accountsUrl} />}
        commands={commands}
        commandsLabel="Search and jump"
        commandsOpen={paletteOpen}
        onCommandsOpenChange={setCommandPaletteOpen}
        onCommand={item => commands.find(command => command.id === item.id)?.run()}
      >
        <ViewTransition key={section?.href ?? pathname} enter={PAGE_CLASSES} exit={PAGE_CLASSES} default="none">
          <div className={styles.page}>{children}</div>
        </ViewTransition>
      </SiliconShell>
    </CurrentAccountProvider>
  );
}
