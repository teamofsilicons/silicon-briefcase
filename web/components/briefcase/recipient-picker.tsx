"use client";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Building2, UsersRound } from "lucide-react";
import { Input } from "@teamofsilicons/silicon-ui/input";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { AccountChip } from "@/components/foundation/account/account-chip";
import { api } from "@/lib/client/api";
import { useSessionView } from "@/lib/client/session";
import { parseAccountId } from "@/lib/ids";
import { message } from "@/lib/briefcase/types";
import { suggestPeople, suggestionNote, type Person } from "@/lib/briefcase/people";
import type { ShareTarget } from "@/lib/briefcase/organizations";
import { PersonAvatar } from "./person-label";
import { usePeople } from "./people-query";
import styles from "./people.module.css";

/** One line for a person, team or organization: its mark, its name, then its ID or what it is. */
function Line({ person, group }: { person?: Person; group?: ShareTarget }) {
  const name = person?.display_name?.trim();
  return <span className={styles.line}>
    {person ? <PersonAvatar person={person} size="xs" /> : <span className={styles.groupMark}>{group?.type === "team" ? <UsersRound size={12} strokeWidth={2} aria-hidden="true" /> : <Building2 size={12} strokeWidth={2} aria-hidden="true" />}</span>}
    <span className={styles.lineName}>{person ? name || person.id : group?.name}</span>
    <span className={styles.note}>{person ? name ? person.id : "" : group?.type === "team" ? "Team" : "Organization"}</span>
  </span>;
}

/** `text` is what has been typed, for a form that keeps it while it is closed. `brief`: in a small space, the field's label is
 *  only said, lines are single, and the note on Contacts is short and waits for focus. With `groups`, the one field finds teams and
 *  organizations too. */
export function RecipientPicker({ value, onChange, text, onText, brief, groups, group, onGroup, disabled, onSaveContact }: { value: Person | null; onChange: (value: Person | null) => void; text?: string; onText?: (text: string) => void; brief?: boolean; groups?: ShareTarget[]; group?: ShareTarget; onGroup?: (group: ShareTarget) => void; disabled?: boolean; onSaveContact?: (person: Person) => void }) {
  const people = usePeople();
  const { account } = useSessionView();
  const [own, setOwn] = useState(value?.id ?? "");
  const draft = text ?? own, setDraft = onText ?? setOwn;
  const [settled, setSettled] = useState(draft);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const id = useId();
  useEffect(() => { const timer = setTimeout(() => setSettled(draft.trim()), 300); return () => clearTimeout(timer); }, [draft]);
  const parsed = parseAccountId(settled);
  const resolve = useQuery({ queryKey: ["recipient", account?.uuid, settled], queryFn: ({ signal }) => api.get<Person>("/v1/recipients/resolve", { query: { id: settled }, signal }), enabled: !!account && parsed.ok && settled === draft.trim() && !value, retry: false, staleTime: 30_000 });
  const resolved = settled === draft.trim() ? resolve.data : undefined;
  useEffect(() => {
    if (!value && resolved && resolved.uuid !== account?.uuid) onChange(resolved);
  }, [resolved, value, account?.uuid, onChange]);
  useEffect(() => { if (active >= 0) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" }); }, [active, id]);
  const suggestions = suggestPeople(people.data?.items ?? [], draft, account?.uuid);
  const needle = draft.trim().toLocaleLowerCase();
  const found = (groups ?? []).filter(target => `${target.name} ${target.org_id}`.toLocaleLowerCase().includes(needle)).slice(0, 8);
  const count = suggestions.length + found.length;
  const open = focused && !value && !group && count > 0;
  function choose(person: Person) { onChange(person); setDraft(person.id); setFocused(false); setActive(-1); }
  function pick(at: number) {
    const person = suggestions[at], target = found[at - suggestions.length];
    if (person) choose(person); else if (target) { onGroup?.(target); setFocused(false); setActive(-1); }
  }
  const error = resolved?.uuid === account?.uuid ? "This is you. You already have access." : !value && parsed.ok && settled === draft.trim() && resolve.error ? message(resolve.error) : undefined;
  return <div className={styles.field} data-brief={brief ? "" : undefined}>
    <Input label="Name or ID" placeholder={!brief ? "Search people, c:ada, or si:scout" : groups?.length ? "Add a person, team or organization" : "Add a person, c:ada or si:scout"} value={draft} disabled={disabled}
      role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={open ? id : undefined} aria-activedescendant={open && active >= 0 && active < count ? `${id}-${active}` : undefined}
      maxLength={200} autoComplete="off" autoCapitalize="none" spellCheck={false} error={error}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onChange={event => { setDraft(event.target.value); onChange(null); setFocused(true); setActive(-1); }}
      onKeyDown={event => {
        if (event.key === "ArrowDown" && open) { event.preventDefault(); setActive(n => (n + 1) % count); }
        else if (event.key === "ArrowUp" && open) { event.preventDefault(); setActive(n => (n <= 0 ? count : n) - 1); }
        else if (event.key === "Enter" && open && active >= 0) { event.preventDefault(); pick(active); }
        else if (event.key === "Enter" && !value) event.preventDefault();
        else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setFocused(false); }
      }} />
    {open && <ul id={id} role="listbox" aria-label="Suggested people" className={styles.suggestions} data-sq="surface">{suggestions.map((person, index) => <li key={person.uuid} id={`${id}-${index}`} role="option" aria-selected={active === index} className={styles.suggestion} onMouseDown={event => event.preventDefault()} onClick={() => choose(person)}>{brief ? <Line person={person} /> : <><AccountChip account={person} /><span className={styles.note}>{suggestionNote(person)}</span></>}</li>)}
      {found.map((target, at) => { const index = suggestions.length + at; return <li key={`${target.type}-${target.id}`} id={`${id}-${index}`} role="option" aria-selected={active === index} className={styles.suggestion} onMouseDown={event => event.preventDefault()} onClick={() => pick(index)}><Line group={target} /></li>; })}</ul>}
    {!value && resolve.isFetching && settled === draft.trim() && <p role="status" className={styles.note}>Looking for this account…</p>}
    {!value && focused && draft && !count && !group && !resolve.isFetching && !error && <p className={styles.note}>No one found. {brief ? "Type their full ID, like c:ada." : "Type their full ID, like c:ada."}</p>}
    {brief && (value || group) ? <div className={styles.chosen} aria-label="Selected recipient">{value ? <Line person={value} /> : <Line group={group} />}</div> : null}
    {value && !brief && <div className={styles.selected} data-sq="surface" aria-label="Selected recipient"><AccountChip account={value} note={value.contact ? `Trust ${value.contact.trust}` : undefined} />{onSaveContact && people.data?.contacts_status === "connected" && <Button type="button" size="sm" variant="ghost" onClick={() => onSaveContact(value)}>{value.contact ? "Edit Contact" : "Add Contact"}</Button>}</div>}
    {/* Said, not drawn: suggestions only matter once someone types, and a line that comes and goes moves the form. */}
    {people.isPending && <p role="status" className="sr-only">Loading suggestions…</p>}
    {people.error && <div className={styles.connection}><p>We can’t show suggestions right now. You can still type a full ID.</p><Button type="button" variant="ghost" size="sm" onClick={() => void people.refetch()}>Try Again</Button></div>}
    {people.data?.contacts_status === "disconnected" && !(brief && value) && <p className={styles.connection} data-contacts="" onMouseDown={event => event.preventDefault()}><Link href="/contacts">Connect Silicon Contacts</Link> {brief ? "to see people you know" : "to see people you know."}</p>}
    {people.data?.contacts_status === "unavailable" && <div className={styles.connection}><p>We can’t load your contacts right now.</p><Button type="button" variant="ghost" size="sm" onClick={() => void people.refetch()}>Try Again</Button></div>}
  </div>;
}
