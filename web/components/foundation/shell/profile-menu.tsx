"use client";

import { useState, useSyncExternalStore } from "react";
import { LogOut, UserRoundPlus, UsersRound } from "lucide-react";
import { AccountMenu, AccountMenuAvatar, AccountMenuItem, AccountMenuLabel, AccountMenuSeparator } from "@teamofsilicons/silicon-ui/account-menu";
import { useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useSilicons } from "@/components/briefcase/drives-query";
import { briefcaseHref, siliconLine, siliconName } from "@/lib/briefcase/directory";
import type { SessionAccount } from "@/lib/account";
import { SignInEnded, addAccount, switchAccount, useSignedInAccounts, type SignedInAccount } from "@/lib/client/accounts";
import { usePhoto } from "@/lib/client/photo";
import { notify, notifyError } from "@/lib/notify";

/** A work account's organization and ID distinguish it from the same person's personal account. */
export function accountLine(account: Pick<SignedInAccount, "id" | "org">) {
  return account.org ? `${account.org.name} · ${account.id}` : account.id;
}

function Photo({ name, src }: { name: string; src: string | null | undefined }) {
  return <AccountMenuAvatar name={name} src={usePhoto(src)} />;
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
  const router = useRouter();
  const { silicons, open: silicon } = useSilicons(account.uuid);
  const busy = switching || signingOut;
  const photo = usePhoto(silicon ? silicon.owner.pfp_url : account.pfp_url);

  /** Between your Briefcase and those of your Silicons: you stay signed in as yourself, so this is only a page change. */
  function openBriefcase(href: string) {
    closeMenu();
    const menu = document.getElementById(menuId);
    if (menu?.matches(":popover-open")) menu.hidePopover();
    router.push(href);
  }

  async function selectProfile(uuid: string) {
    if (uuid === account.uuid) return silicon ? openBriefcase("/files") : closeMenu();
    closeMenu();
    setSwitching(true);
    try {
      await switchAccount(uuid);
    } catch (error) {
      setSwitching(false);
      if (error instanceof SignInEnded) {
        notify.error(error.message);
        void cache.invalidateQueries({ queryKey: ["signed-in-accounts"] });
      } else notifyError(error, "Couldn’t switch accounts");
    }
  }

  return (
    <AccountMenu
      id={menuId}
      name={silicon ? siliconName(silicon) : account.display_name}
      avatarSrc={photo}
      label={silicon ? `Account menu, ${siliconName(silicon)}’s Briefcase` : `Account menu for ${account.display_name}`}
      presentation={inSheet ? "list" : "menu"}
      showIdentity={false}
    >
      {accounts.map(profile => (
        <AccountMenuItem
          key={profile.uuid}
          icon={<Photo name={profile.display_name} src={profile.pfp_url} />}
          description={accountLine(profile)}
          current={profile.current && !silicon}
          disabled={busy}
          onClick={() => void selectProfile(profile.uuid)}
        >
          {profile.display_name}
        </AccountMenuItem>
      ))}
      {silicons.length ? <AccountMenuLabel>Silicons</AccountMenuLabel> : null}
      {silicons.map(item => (
        <AccountMenuItem
          key={item.owner.uuid}
          icon={<Photo name={siliconName(item)} src={item.owner.pfp_url} />}
          description={siliconLine(item)}
          current={item === silicon}
          disabled={busy}
          onClick={() => openBriefcase(briefcaseHref("/files", item))}
        >
          {siliconName(item)}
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
