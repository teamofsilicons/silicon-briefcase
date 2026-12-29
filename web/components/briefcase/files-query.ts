"use client";

/** What the file pages ask for. A page, and the row, folder or link that is about to open it, ask under the same key, so
 *  the answer is often there before the page is. */
import { infiniteQueryOptions, queryOptions, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { useRouter } from "next/navigation";
import { api } from "@/lib/client/api";
import { useCurrentAccount } from "@/lib/client/accounts";
import type { Entry, EntryPage, SharedPage } from "@/lib/briefcase/types";
import type { FileMode } from "./directory-view";

type Account = { uuid: string; id?: string | null };
export type FilesPlace = { mode: FileMode; account: Account; drive?: string; folder?: string; filter?: string; from?: string; contacts?: string; trust?: string };

/** Your own drive has three names in addresses: none, your ID and your UUID. One name keeps one copy of its files. */
const owned = (drive: string, account: Account) => !drive || drive === account.id ? account.uuid : drive;

export function filesQuery({ mode, account, drive = "", folder = "", filter = "", from = "", contacts = "", trust = "" }: FilesPlace) {
  const place = owned(drive, account);
  return infiniteQueryOptions({
    queryKey: ["files", mode, account.uuid, place, folder, filter, from, contacts, trust], initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }): Promise<EntryPage | SharedPage> => {
      if (mode === "shared") {
        if (trust && (!Number.isInteger(Number(trust)) || Number(trust) < 1 || Number(trust) > 255)) throw new Error("Choose a trust level from 1 to 255.");
        return api.get<SharedPage>("/v1/shared", { query: { cursor: pageParam, from: from || undefined, contacts: contacts || undefined, min_trust: trust || undefined }, signal });
      }
      return api.get<EntryPage>(mode === "bin" ? "/v1/bin" : "/v1/entries", {
        query: { drive: place === account.uuid ? undefined : place, cursor: pageParam, ...(mode !== "bin" ? { path: mode === "files" && !filter ? folder : undefined, filter: mode === "recent" ? "last:100" : filter } : {}) }, signal,
      });
    }, getNextPageParam: last => last.next_cursor ?? undefined,
  });
}

/** The open folder itself: its access and details. */
export function folderQuery(account: Account, drive: string, folder: string) {
  const place = owned(drive, account);
  return queryOptions({
    queryKey: ["folder", account.uuid, place, folder],
    queryFn: () => api.get<Entry>(`/v1/paths/${encodeURIComponent(place)}/${folder.split("/").map(encodeURIComponent).join("/")}`),
  });
}

function load(cache: QueryClient, place: FilesPlace) {
  void cache.prefetchInfiniteQuery(filesQuery(place));
  if (place.mode === "files" && place.folder) void cache.prefetchQuery(folderQuery(place.account, place.drive ?? "", place.folder));
}

/** One pointer, so one place it may be resting on. */
let resting: ReturnType<typeof setTimeout> | undefined;
/** Long enough that a pointer on its way somewhere else asks for nothing. */
const REST = 100;

/** Starts loading a place once the pointer or focus has rested on what opens it. No place: it has moved off again. */
export function useLoadAhead() {
  const cache = useQueryClient();
  const account = useCurrentAccount();
  return (place?: Omit<FilesPlace, "account">) => {
    clearTimeout(resting);
    if (place && account) resting = setTimeout(() => load(cache, { ...place, account }), REST);
  };
}

/** Opens an address of My files. From My files itself only the address changes: the page is already here, and asking the
 *  server for it again would hold the files up. */
export function openFiles(router: ReturnType<typeof useRouter>, href: string) {
  if (window.location.pathname !== "/files") return router.push(href);
  window.history.pushState(null, "", href);
  document.getElementById("main")?.scrollTo({ top: 0 });
  window.scrollTo({ top: 0 });
}
