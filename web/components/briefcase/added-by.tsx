"use client";

/** Who put a file or folder here: an account, or the app that made it. The service names an account by its uuid, so
 *  everyone but you is looked up once. */
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import type { AppInfo, Entry } from "@/lib/briefcase/types";
import { systemFolder } from "@/lib/briefcase/directory";
import { useSessionView } from "@/lib/client/session";
import { AppLogo, useApps } from "./apps";
import { useAccounts } from "./people-query";
import styles from "./directory-view.module.css";

export type Adder = { name: string; photo?: string | null; /** Whose initials stand in for a photo, when not `name`. */ initials?: string; app?: AppInfo | true };

const appOf = (entry: Entry) => entry.origin_app_id ?? (entry.owner?.type === "application" ? entry.owner.id : null);
/** The uuid to look up, when an account and not an app added it. */
const accountOf = (entry: Entry) => entry.owner && entry.owner.type !== "application" && !entry.origin_app_id ? entry.owner.id : null;

/** Who or what added it, as one comparable ID. */
export const sourceOf = (entry: Entry) => appOf(entry) ?? accountOf(entry) ?? "";

export function useAdders(entries: Entry[]): (entry: Entry) => Adder | null {
  const { account } = useSessionView();
  const appInfo = useApps(entries.map(appOf));
  const people = useAccounts(entries.map(accountOf).filter(id => id !== account?.uuid));
  return entry => {
    // Briefcase makes the drive's `apps` folder and keeps that name for it, though the service names the drive's owner.
    if (systemFolder(entry) === "apps" && entry.visibility !== "traversal") return { name: "Briefcase", app: true };
    const id = accountOf(entry);
    if (id && id === account?.uuid) return { name: "You", photo: account.pfp_url, initials: account.display_name?.trim() || account.id?.replace(/^(c|si):/, "") };
    if (id) {
      const person = people.get(id);
      if (person?.data) return { name: person.data.display_name?.trim() || person.data.id || "Unknown account", photo: person.data.pfp_url };
      return person?.isError ? { name: "Unknown account" } : null;
    }
    const app = appOf(entry);
    if (app) return { name: appInfo(app).name, app: appInfo(app) };
    // Other folders Briefcase keeps have no owner. One you see only in part says nothing.
    return entry.visibility === "traversal" || entry.owner === undefined ? null : { name: "Briefcase", app: true };
  };
}

/** `plain` is the name alone, for a list. `others` are the names of further people, counted after the first. */
export function AddedBy({ adder, others = [], plain }: { adder: Adder; others?: string[]; plain?: boolean }) {
  return (
    <span className={styles.adder}>
      {plain ? null : adder.app ? adder.app === true ? null : <AppLogo app={adder.app} size="small" /> : <span aria-hidden="true"><Avatar size="xs" name={adder.initials || adder.name} src={adder.photo ?? undefined} /></span>}
      <span className={styles.name} title={[adder.name, ...others].join(", ")}>{adder.name}</span>
      {others.length ? <span className={styles.more}>+{others.length}<span className="sr-only"> more</span></span> : null}
    </span>
  );
}
