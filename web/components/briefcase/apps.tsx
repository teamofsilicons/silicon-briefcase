"use client";

/** The names and logos of connected apps. Briefcase knows an app only by its ID; Silicon Accounts has the rest. */
import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { appIn, placeNames } from "@/lib/briefcase/directory";
import type { AppInfo, Entry } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import styles from "./directory-view.module.css";

export function useApps(ids: (string | null | undefined)[]): (id: string) => AppInfo {
  const wanted = [...new Set(ids)].filter((id): id is string => !!id);
  const found = useQueries({
    queries: wanted.map(id => ({ queryKey: ["app", id], staleTime: 10 * 60_000, retry: false, queryFn: () => api.get<AppInfo>(`/apps/${encodeURIComponent(id)}`) })),
  });
  const apps = new Map(wanted.map((id, index) => [id, found[index]?.data]));
  return id => apps.get(id) ?? { id, name: id, logo_url: null };
}

/** What a path is called, folder by folder: `apps/dm/Photos` is Apps, Silicon DM, Photos. */
export function usePlaces(paths: string[]): (path: string) => string[] {
  const app = useApps(paths.map(appIn));
  return path => placeNames(path, id => app(id).name);
}

/** An entry's name as it is shown: its own, except for the folders Briefcase keeps for apps. */
export function useEntryName(entry: Pick<Entry, "name" | "path" | "type">): string {
  const path = entry.type === "folder" ? entry.path : "";
  return usePlaces([path])(path).at(-1) ?? entry.name;
}

/** An app's logo in a rounded square: 20px in a line of text, 28px in a list, 40px on a card. Its first letter stands in
 *  until the logo is there, or when there is none. */
export function AppLogo({ app, size }: { app: AppInfo; size?: "small" | "large" }) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const logo = app.logo_url && app.logo_url !== broken ? app.logo_url : null;
  return (
    <span className={styles.appLogo} data-size={size} aria-hidden="true">
      {logo && loaded === logo ? null : <span>{app.name.replace(/^Silicon /, "").charAt(0).toUpperCase()}</span>}
      {/* eslint-disable-next-line @next/next/no-img-element -- images are shown as they are here (next.config.ts) */}
      {logo ? <img src={logo} alt="" onLoad={() => setLoaded(logo)} onError={() => setBroken(logo)} /> : null}
    </span>
  );
}
