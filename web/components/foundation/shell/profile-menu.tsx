"use client";

import { useState, useSyncExternalStore } from "react";
import { LogOut, UserRoundPlus, UsersRound } from "lucide-react";
import { AccountMenu, AccountMenuAvatar, AccountMenuItem, AccountMenuSeparator } from "@teamofsilicons/silicon-ui/account-menu";
import { useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import { useQueryClient } from "@tanstack/react-query";
import type { SessionAccount } from "@/lib/account";
import { SignInEnded, addAccount, switchAccount, useSignedInAccounts, type SignedInAccount } from "@/lib/client/accounts";
import { notify, notifyError } from "@/lib/notify";

/** A work account's organization and ID distinguish it from the same person's personal account. */
export function accountLine(account: Pick<SignedInAccount, "id" | "org">) {
  return account.org ? `${account.org.name} · ${account.id}` : account.id;
}

const menuId = "briefcase-account-menu";

// AccountMenu uses a native popover. Fetch other profiles only when it opens, including by keyboard.
function subscribeToMenu(change: () => void) {
  const menu = document.getElementById(menuId);
  menu?.addEventListener("toggle", change);
  return () => menu?.removeEventListener("toggle", change);
}

export function ProfileMenu({ account, accountsUrl, onSignOut, signingOut }: {
  account: SessionAccount;
  accountsUrl: string;
  onSignOut: () => Promise<void>;
  signingOut: boolean;
}) {
  const { place, closeMenu } = useAppShell();
  const inSheet = place === "menu";
  const open = useSyncExternalStore(subscribeToMenu, () => inSheet || !!document.getElementById(menuId)?.matches(":popover-open"), () => false);
  const { accounts } = useSignedInAccounts(open);
  const [switching, setSwitching] = useState(false);
  const cache = useQueryClient();
  const busy = switching || signingOut;

  async function selectProfile(uuid: string) {
    closeMenu();
    if (uuid === account.uuid) return;
    setSwitching(true);
    try {
      await switchAccount(uuid);
    } catch (error) {
      setSwitching(false);
      if (error instanceof SignInEnded) {
        notify.error(error.message);
        void cache.invalidateQueries({ queryKey: ["signed-in-accounts"] });
      } else notifyError(error, "Could not switch accounts");
    }
  }

  return (
    <AccountMenu
      id={menuId}
      name={account.display_name}
      avatarSrc={account.pfp_url ?? undefined}
      label={`Account menu for ${account.display_name}`}
      presentation={inSheet ? "list" : "menu"}
      showIdentity={false}
    >
      {accounts.map(profile => (
        <AccountMenuItem
          key={profile.uuid}
          icon={<AccountMenuAvatar name={profile.display_name} src={profile.pfp_url ?? undefined} />}
          description={accountLine(profile)}
          current={profile.current}
          disabled={busy}
          onClick={() => void selectProfile(profile.uuid)}
        >
          {profile.display_name}
        </AccountMenuItem>
      ))}
      <AccountMenuSeparator />
      <AccountMenuItem icon={<UserRoundPlus size={16} />} disabled={busy} onClick={() => { closeMenu(); addAccount(); }}>Add another account</AccountMenuItem>
      <AccountMenuItem icon={<UsersRound size={16} />} href={`${accountsUrl}/linked-accounts`} target="_blank" rel="noopener" onClick={closeMenu}>Your accounts</AccountMenuItem>
      <AccountMenuItem icon={<LogOut size={16} />} disabled={busy} onClick={() => { closeMenu(); void onSignOut(); }}>
        {signingOut ? "Signing out" : "Sign out"}
      </AccountMenuItem>
    </AccountMenu>
  );
}
