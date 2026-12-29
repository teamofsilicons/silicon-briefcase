import { cache } from "react";
import type { Account, Drive } from "@/lib/briefcase/types";
import { requireSession, tryApiFetch } from "./rsc";

type Profile = Pick<Account, "display_name" | "pfp_url">;
/** Briefcase often knows a Silicon only by its ID, so its name and photo are looked up and kept for a few minutes. */
const KEEP = 5 * 60_000;
const profiles = new Map<string, { at: number; profile: Profile }>();

/** The drives this account opens, each Silicon with its name and photo when it shares them. One read per request. */
export const loadDrives = cache(async () => {
  const [session, result] = await Promise.all([requireSession(), tryApiFetch<{ items: Drive[] }>("/v1/drives")]);
  if (!result.data) return result;
  const items = await Promise.all(result.data.items.map(async drive => {
    if (drive.relation !== "custodial" || (drive.owner.display_name && drive.owner.pfp_url)) return drive;
    // Saved names are the reader's own, so what one account sees is never kept for another.
    const key = `${session.account.uuid}:${drive.owner.uuid}`;
    let known = profiles.get(key);
    if (!known || known.at < Date.now() - KEEP) {
      const { data } = await tryApiFetch<Account>(`/v1/recipients/resolve?id=${encodeURIComponent(drive.owner.uuid)}`);
      if (!data) return drive;
      known = { at: Date.now(), profile: { display_name: data.display_name, pfp_url: data.pfp_url } };
      if (profiles.size >= 2_000) profiles.clear();
      profiles.set(key, known);
    }
    return { ...drive, owner: { ...drive.owner, display_name: known.profile.display_name ?? drive.owner.display_name, pfp_url: known.profile.pfp_url ?? drive.owner.pfp_url } };
  }));
  return { data: { items }, error: null };
});
