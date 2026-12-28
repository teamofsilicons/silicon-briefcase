"use client";
import { useQuery } from "@tanstack/react-query";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { AccountChip, type ChipAccount } from "@/components/foundation/account/account-chip";
import { useSessionView } from "@/lib/client/session";
import { api } from "@/lib/client/api";
import { withProfile, type Person } from "@/lib/briefcase/people";
import { usePeople } from "./people-query";

/**
 * The best-known details for an account: a saved contact first, then (with `resolve`) its public profile, else what the
 * caller has. Saved details are always matched by immutable UUID, never a reusable public ID.
 */
export function usePerson(person: ChipAccount, resolve = false): ChipAccount {
  const people = usePeople();
  const session = useSessionView();
  const known = people.data?.items.find(p => p.uuid === person.uuid);
  const profile = useQuery({ queryKey: ["recipient", session.account?.uuid, person.uuid], queryFn: ({ signal }) => api.get<Person>("/v1/recipients/resolve", { query: { id: person.uuid }, signal }), enabled: resolve && !!person.uuid && !known?.display_name, retry: false, staleTime: 30_000 });
  const best = withProfile(known, profile.data ?? person) ?? person;
  return { ...best, id: best.id ?? person.id, kind: best.kind ?? person.kind };
}

export function PersonLabel({ person, resolve = false, note }: { person: ChipAccount; resolve?: boolean; note?: string }) {
  return <AccountChip account={usePerson(person, resolve)} note={note} />;
}

/** What to call an account: its name, or its ID without the c: or si:, which says nothing about who it is. */
export const shownName = (person?: { id?: string | null; display_name?: string | null }) => person?.display_name?.trim() || person?.id?.replace(/^(c|si):/, "") || "Someone";

/** A person's photo (or initials) at a row's lead size, 28px like the rows' tiles; `xs` is 20px, for close lists. */
export function PersonAvatar({ person, size = "sm" }: { person: ChipAccount; size?: "sm" | "xs" }) {
  const name = shownName(person);
  return <Avatar name={name} src={person.pfp_url ?? person.fallback_pfp_url ?? undefined} size={size} aria-hidden="true" />;
}
