"use client";

/** What a file's panel, its lightbox and its share dialog ask the service, under the same keys, so one answer serves all. */
import { useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import { notify } from "@/lib/notify";
import { entryUrl, message, type Activity, type Entry, type Grant, type LinkAccess, type Version } from "@/lib/briefcase/types";

type Paged<T> = { items: T[]; next_cursor: string | null };
const paged = { initialPageParam: null as string | null, getNextPageParam: (last: { next_cursor: string | null }) => last.next_cursor ?? undefined };

/** The entry as it is now, starting from the one the list had. */
export const useEntry = (entry: Entry) => useQuery({ queryKey: ["entry", entry.id], queryFn: () => api.get<Entry>(entryUrl(entry.id)), initialData: entry, enabled: !entry.deleted_at }).data;
export const useLinkAccess = (entry: Entry, enabled = true) => useQuery({ queryKey: ["link", entry.id], queryFn: () => api.get<LinkAccess>(entryUrl(entry.id, "/link-access")), enabled });
export const useGrants = (entry: Entry, enabled: boolean) => useInfiniteQuery({ ...paged, queryKey: ["grants", entry.id], queryFn: ({ pageParam }) => api.get<Paged<Grant>>(entryUrl(entry.id, "/invitations"), { query: { cursor: pageParam } }), enabled });
export const useVersions = (entry: Entry, enabled: boolean) => useInfiniteQuery({ ...paged, queryKey: ["versions", entry.id], queryFn: ({ pageParam }) => api.get<Paged<Version>>(entryUrl(entry.id, "/versions"), { query: { cursor: pageParam } }), enabled });
export const useActivity = (entry: Entry, enabled: boolean) => useQuery({ queryKey: ["activity", entry.id], queryFn: () => api.get<{ items: Activity[] }>(entryUrl(entry.id, "/activity")), enabled });

/** Asks again for everything a change to an entry can alter. */
export const refreshEntry = (cache: QueryClient, id: string) => Promise.all([["files"], ["folder"], ["move-folders"], ...["entry", "link", "grants", "versions", "activity"].map(key => [key, id])].map(queryKey => cache.invalidateQueries({ queryKey })));

export type Act = (work: () => Promise<unknown>, success: string) => Promise<void>;

/** Makes a change to an entry, says so, and refreshes it. */
export function useAct(id: string) {
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const act: Act = async (work, success) => {
    setBusy(true); setFailure("");
    try {
      const result = await work();
      notify.success(result && typeof result === "object" && "pending_review" in result && result.pending_review ? "Sent for review" : success);
      await refreshEntry(cache, id);
    } catch (error) { setFailure(message(error)); } finally { setBusy(false); }
  };
  return { act, busy, failure, clear: () => setFailure("") };
}
