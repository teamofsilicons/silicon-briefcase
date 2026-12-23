"use client";

import { Bot, ChevronDown, HardDrive } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@teamofsilicons/silicon-ui/dropdown-menu";
import { drivesQuery } from "@/components/briefcase/drives-query";
import { driveContext, resolveDrive } from "@/lib/briefcase/directory";
import type { Drive } from "@/lib/briefcase/types";
import { isWorkAccount, useCurrentAccount } from "@/lib/client/accounts";
import { useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import styles from "./sidebar.module.css";

function ownerName(drive: Drive) {
  return drive.owner.display_name?.trim() || drive.owner.id || "Silicon";
}

function optionMeta(drive: Drive, accountUuid: string, accountId?: string | null) {
  if (drive.relation === "custodial") return "Managed drive";
  return drive.owner.uuid === accountUuid ? (isWorkAccount({ id: accountId || "" }) ? "Work drive" : "Personal drive") : "Own drive";
}

function DriveOption({ drive, accountUuid, accountId }: { drive: Drive; accountUuid: string; accountId?: string | null }) {
  const own = drive.relation === "own";
  return (
    <span className={styles.driveOption}>
      <span className={styles.driveOptionName}>{own ? "My files" : `${ownerName(drive)}’s files`}</span>
      <span className={styles.driveOptionMeta}>{optionMeta(drive, accountUuid, accountId)}</span>
    </span>
  );
}

export function DriveSwitcher() {
  const router = useRouter();
  const drive = useSearchParams().get("drive") || "";
  const account = useCurrentAccount();
  const { closeMenu } = useAppShell();
  const accountUuid = account?.uuid ?? "";
  const drives = useQuery({ ...drivesQuery(accountUuid), enabled: !!accountUuid });
  const items = drives.data?.items ?? [];
  const resolved = resolveDrive(items, drive, accountUuid, account?.id);
  const current = resolved.active;
  const context = driveContext(current, resolved.section === "/shared", isWorkAccount(account));
  const own = items.filter(item => item.relation === "own");
  const managed = items.filter(item => item.relation === "custodial");
  const selectedValue = current?.owner.uuid ?? own[0]?.owner.uuid ?? "";

  function choose(value: string) {
    const selected = items.find(item => item.owner.uuid === value);
    if (!selected) return;
    closeMenu();
    const query = selected.relation === "custodial" ? `?drive=${encodeURIComponent(selected.owner.uuid)}` : "";
    router.push(`/files${query}`);
  }

  function manageSilicons() {
    closeMenu();
    router.push("/silicons");
  }

  return (
    <li>
      <DropdownMenuRoot>
        <DropdownMenuTrigger asChild>
          <button type="button" data-nav-item="" className={styles.driveItem} aria-label={`Switch drive, ${context.title}, ${context.label}`} onClick={closeMenu}>
            <span className={styles.driveIcon} aria-hidden="true"><HardDrive size={16} strokeWidth={2} /></span>
            <span className={styles.driveLabel}>
              <span className={styles.driveName}>{context.title}</span>
              <span className={styles.driveMeta}>· {context.label}</span>
            </span>
            <span className={styles.driveChevron} aria-hidden="true"><ChevronDown size={16} strokeWidth={1.8} /></span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="start">
          <DropdownMenuLabel>Choose a drive</DropdownMenuLabel>
          {own.length || managed.length ? (
            <DropdownMenuRadioGroup value={selectedValue} onValueChange={choose}>
              {own.length ? (
                <>
                  {own.map(item => <DropdownMenuRadioItem key={item.owner.uuid} value={item.owner.uuid} icon={<HardDrive size={16} strokeWidth={2} />}><DriveOption drive={item} accountUuid={accountUuid} accountId={account?.id} /></DropdownMenuRadioItem>)}
                </>
              ) : null}
              {managed.length ? (
                <>
                  {own.length ? <DropdownMenuSeparator /> : null}
                  {managed.map(item => <DropdownMenuRadioItem key={item.owner.uuid} value={item.owner.uuid} icon={<Bot size={16} strokeWidth={2} />}><DriveOption drive={item} accountUuid={accountUuid} accountId={account?.id} /></DropdownMenuRadioItem>)}
                </>
              ) : null}
            </DropdownMenuRadioGroup>
          ) : (
            <DropdownMenuItem disabled icon={<HardDrive size={16} strokeWidth={2} />}>{drives.isPending ? "Loading drives…" : drives.isError ? "Couldn’t load drives" : "No drives available"}</DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem icon={<Bot size={16} strokeWidth={2} />} onSelect={manageSilicons}>Manage Silicons</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </li>
  );
}
