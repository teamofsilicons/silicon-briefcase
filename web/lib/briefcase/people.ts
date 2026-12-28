import type { ChipAccount } from "@/components/foundation/account/account-chip";
import { distance, normalized } from "./match";

export type Person = ChipAccount & {
  uuid: string;
  invited?: number;
  received?: number;
  last_invited_at?: string | null;
  contact?: { name: string; trust: number; photo_id: string | null };
};
export type People = { items: Person[]; contacts_status: "connected" | "disconnected" | "unavailable" };
export type Contact = {
  uuid: string; account: Person; name: string; trust: number; photo_id: string | null;
};
export type Contacts = { connected: boolean; items: Contact[] };
export function contactPerson(contact: Contact): Person {
  return { ...contact.account, uuid: contact.uuid, id: contact.account.id || contact.uuid, display_name: contact.name,
    pfp_url: contact.photo_id ? `/api/v1/contacts/photos/${encodeURIComponent(contact.photo_id)}` : contact.account.pfp_url,
    fallback_pfp_url: contact.account.pfp_url,
    contact: { name: contact.name, trust: contact.trust, photo_id: contact.photo_id } };
}
/** Someone as the people list has them, with their profile filling in the name and photo it lacks: it can know an ID alone. */
export function withProfile<P extends Partial<Omit<Person, "id">> & { id?: string | null }>(known: P | undefined, profile: Partial<Omit<Person, "id">> & { id?: string | null } | undefined) {
  if (!known) return profile;
  return { ...known, id: known.id ?? profile?.id, display_name: known.display_name ?? profile?.display_name, pfp_url: known.pfp_url ?? known.fallback_pfp_url ?? profile?.pfp_url };
}
export const inviteScore = (person: Person) => 2 * (person.invited ?? 0) + (person.received ?? 0);
export function matchesPerson(person: Person, query: string): boolean {
  const needle = normalized(query).slice(0, 200);
  if (!needle) return true;
  if ((needle.startsWith("si:") && person.kind !== "silicon") || (needle.startsWith("c:") && person.kind !== "carbon")) return false;
  const haystack = normalized(`${person.id} ${person.display_name ?? ""} ${person.contact?.name ?? ""}`);
  const words = haystack.split(/[^\p{L}\p{N}_-]+/u).filter(Boolean);
  return needle.split(/\s+/).every(part => {
    if (haystack.includes(part)) return true;
    const word = part.replace(/^(c|si):/, "");
    if (word.length < 3) return false;
    const edits = word.length >= 7 ? 2 : 1;
    return words.some(candidate => {
      if (Math.abs(candidate.length - word.length) <= edits && distance(word, candidate) <= edits) return true;
      if (candidate.length > word.length + 4) return false;
      let index = 0;
      for (const letter of candidate) if (letter === word[index]) index++;
      return index === word.length;
    });
  });
}

/** Filtering never changes the requested ranking: weighted history, recency, then trust. */
export function suggestPeople(people: Person[], query = "", self?: string, limit = 12): Person[] {
  const unique = new Map(people.filter(p => p.uuid !== self && p.id && matchesPerson(p, query)).map(p => [p.uuid, p]));
  return [...unique.values()].sort((a, b) =>
    inviteScore(b) - inviteScore(a)
    || (Date.parse(b.last_invited_at ?? "") || 0) - (Date.parse(a.last_invited_at ?? "") || 0)
    || (b.contact?.trust ?? 0) - (a.contact?.trust ?? 0)
    || (a.display_name || a.id).localeCompare(b.display_name || b.id)
    || a.uuid.localeCompare(b.uuid)).slice(0, limit);
}
/** Who to offer when choosing whose shares to see: those who share with you most, then latest, then by name. A search puts
 *  the letters as typed before near misses. */
export function findSharers(people: Person[], query = ""): Person[] {
  const needle = normalized(query);
  const exact = (person: Person) => Number(!!needle && normalized(`${person.id} ${person.display_name ?? ""} ${person.contact?.name ?? ""}`).includes(needle));
  return people.filter(person => matchesPerson(person, query)).map(person => ({ person, exact: exact(person) })).sort((a, b) =>
    b.exact - a.exact
    || (b.person.received ?? 0) - (a.person.received ?? 0)
    || (Date.parse(b.person.last_invited_at ?? "") || 0) - (Date.parse(a.person.last_invited_at ?? "") || 0)
    || (a.person.display_name || a.person.id).localeCompare(b.person.display_name || b.person.id)).map(({ person }) => person);
}
export function suggestionNote(person: Person): string {
  if ((person.invited ?? 0) + (person.received ?? 0) > 1) return "Frequently invited";
  if (inviteScore(person)) return "Recent invite";
  return person.contact ? `Contact · Trust ${person.contact.trust}` : "Silicon Accounts";
}
