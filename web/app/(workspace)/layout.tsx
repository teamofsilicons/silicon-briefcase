/**
 * The signed-in workspace around every page under it: the session is checked here on the server (no session: the
 * hosted sign-in, coming back to this page), then the providers (query client, toasts, squircles, the session keeper)
 * and the app shell (sidebar, phone menu, ⌘K, account menu). One instance stays mounted while you move between pages.
 */
import type { ReactNode } from "react";
import { Providers } from "@/components/foundation/providers";
import { AppShell } from "@/components/foundation/shell/app-shell";
import { loadDrives } from "@/lib/server/drives";
import { serverEnv } from "@/lib/server/env";
import { requireSession } from "@/lib/server/rsc";
import { accountsOrigin } from "@/lib/server/site";

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  // Known before the first paint, so opening a Silicon's Briefcase never shows your own sidebar first.
  const drives = await loadDrives();
  return (
    <Providers session={{ signedIn: true, account: session.account, expiresAt: session.expiresAt }} direct={serverEnv().transferOrigins.length > 0}>
      <AppShell account={session.account} accountsUrl={await accountsOrigin()} drives={drives.data ?? undefined}>
        {children}
      </AppShell>
    </Providers>
  );
}
