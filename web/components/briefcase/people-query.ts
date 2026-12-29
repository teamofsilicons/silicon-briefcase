"use client";
import { useQueries, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import { useSessionView } from "@/lib/client/session";
import type { Contacts, People } from "@/lib/briefcase/people";
import type { Account } from "@/lib/briefcase/types";

export function usePeople(enabled = true) {
  const { account } = useSessionView();
  return useQuery({ queryKey: ["people", account?.uuid], queryFn: ({ signal }) => api.get<People>("/v1/recipients", { signal }), enabled: enabled && !!account, staleTime: 30_000 });
}
export function useContacts() {
  const { account } = useSessionView();
  return useQuery({ queryKey: ["contacts", account?.uuid], queryFn: ({ signal }) => api.get<Contacts>("/v1/contacts", { signal }), enabled: !!account, staleTime: 30_000 });
}

/** Accounts the service names only by uuid, each looked up once. */
export function useAccounts(ids: (string | null | undefined)[]) {
  const { account } = useSessionView();
  const wanted = [...new Set(ids)].filter((id): id is string => !!id);
  const found = useQueries({
    // The same lookup as a Silicon's name and photo (drives-query.ts), so one answer serves both.
    queries: wanted.map(id => ({
      queryKey: ["silicon-profile", account?.uuid ?? "", id], staleTime: 5 * 60_000, retry: false, enabled: !!account,
      queryFn: () => api.get<Account>("/v1/recipients/resolve", { query: { id } }),
    })),
  });
  return new Map(wanted.map((id, index) => [id, found[index]]));
}
