"use client";

/**
 * Sharing a file or folder: with whom (people, a team, or the whole organization, as Silicon UI's segmented control),
 * then the recipient, the access and an optional expiry, and the one primary action, as a section: its h2 over one box,
 * like the other sections of a file's Sharing tab. Notices are Silicon UI alerts.
 */
import { ChevronDown } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { Input } from "@teamofsilicons/silicon-ui/input";
import { Select } from "@teamofsilicons/silicon-ui/select";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { LoadNote } from "@/components/foundation/feedback/load-failed";
import { api } from "@/lib/client/api";
import type { Person } from "@/lib/briefcase/people";
import { groupShareBody } from "@/lib/briefcase/organizations";
import { RecipientPicker } from "./recipient-picker";
import { ContactEditor } from "./contacts";
import { useOrganizations } from "./organizations-query";
import styles from "./people.module.css";

type Draft = { id: string; kind: string; recipient: Person | null; text: string; targetId: string; rights: string; minutes: string };
const blank = (id: string): Draft => ({ id, kind: "account", recipient: null, text: "", targetId: "", rights: "read", minutes: "" });

/** A share being filled in for one entry. Whoever holds it can close the form and open it again as it was left. */
export function useShareDraft(id: string) {
  const [saved, setSaved] = useState<Draft>(() => blank(id));
  const set = useCallback((change: Partial<Draft>) => setSaved(last => ({ ...(last.id === id ? last : blank(id)), ...change })), [id]);
  return { value: saved.id === id ? saved : blank(id), set };
}
export type ShareDraft = ReturnType<typeof useShareDraft>;

/** What can be shared, in the fewest words where the form is small. */
export const accessOptions = (folder: boolean, small = false) => [
  { value: "read", label: small ? "Can view" : "Can view and download" },
  { value: "read,update", label: small ? "Can edit" : "Can view and edit" },
  ...(folder ? [{ value: "read,write", label: small ? "Can add files" : "Can view and add files" }, { value: "read,write,update", label: small ? "Can add and edit" : "Can view, add, and edit" }] : []),
];

/** The browser's own list, for a popover: Silicon UI's would open behind it. */
function PlainSelect({ label, placeholder, value, onValueChange, disabled, options }: { label: string; placeholder?: string; value: string; onValueChange: (value: string) => void; disabled?: boolean; options: { value: string; label: string }[] }) {
  const id = useId();
  return <div className={styles.plainSelect}><label htmlFor={id}>{label}</label><span>
    <select id={id} value={value} disabled={disabled} onChange={event => onValueChange(event.target.value)}>{placeholder ? <option value="" disabled>{placeholder}</option> : null}{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
    <ChevronDown size={16} strokeWidth={2} aria-hidden="true" />
  </span></div>;
}

/** `plain`: what is around it already has a title and a box. `small`: one field for anyone, and the rest once someone is chosen. */
export function ShareAccess({ plain, small, draft, endpoint, folder, busy, act }: { plain?: boolean; small?: boolean; draft: ShareDraft; endpoint: string; folder: boolean; busy: boolean; act: (work: () => Promise<unknown>, success: string) => Promise<void> }) {
  const organizations = useOrganizations();
  const { kind, recipient, text, targetId, rights, minutes } = draft.value;
  const { set } = draft;
  const setRecipient = useCallback((person: Person | null) => set({ recipient: person }), [set]);
  const setText = useCallback((typed: string) => set({ text: typed }), [set]);
  const [editingContact, setEditingContact] = useState<Person | null>(null);
  const Choice = small ? PlainSelect : Select;
  const cache = useQueryClient();
  const pending = useRef<{ fingerprint: string; key: string } | null>(null);
  const targets = organizations.data?.share_targets.filter(target => target.type === kind) ?? [];
  const target = targets.find(target => target.id === targetId);
  async function share() {
    let body;
    if (kind === "account") {
      if (!recipient) throw new Error("Choose who to share with.");
      const lifetime = minutes ? Number(minutes) : null;
      if (lifetime !== null && (!Number.isInteger(lifetime) || lifetime < 1 || lifetime > 43200)) throw new Error("Choose from 1 to 43,200 minutes.");
      body = { principal: { type: recipient.kind, id: recipient.uuid }, access: lifetime ? ["read"] : rights.split(","), inherit: folder, ...(lifetime ? { expires_in_minutes: lifetime } : {}) };
    } else {
      if (!target || organizations.error) throw new Error("Choose a team or organization from the list.");
      body = groupShareBody(target, rights.split(","), folder, minutes);
    }
    const fingerprint = JSON.stringify(body);
    if (pending.current?.fingerprint !== fingerprint) pending.current = { fingerprint, key: crypto.randomUUID() };
    const value = await api.post(endpoint + "/invitations", body, { idempotencyKey: pending.current.key });
    pending.current = null;
    await cache.invalidateQueries({ queryKey: ["people"] });
    if (small) set({ recipient: null, text: "", targetId: "", minutes: "" });
    return value;
  }
  return <section className={styles.shareSection} data-small={small ? "" : undefined} aria-label="Share access">
    {plain ? null : <div className={styles.shareHead}>
      <h2 className={styles.shareTitle}>Share access</h2>
      <p className={styles.shareText}>Share with people, a team, or your whole organization.</p>
    </div>}
    <form data-sq={plain ? undefined : "surface"} className={plain ? styles.sharePlain : styles.share} onSubmit={event => { event.preventDefault(); void act(share, "Shared"); }} aria-label="Share access">
    {small ? <>
      <RecipientPicker brief value={recipient} onChange={setRecipient} text={text} onText={typed => set({ text: typed, kind: "account", targetId: "" })} disabled={busy}
        groups={organizations.data?.share_targets} group={target} onGroup={group => set({ kind: group.type, targetId: group.id, text: group.name, recipient: null })} />
      {organizations.error ? <p className={styles.shareNote}>We can’t show your teams right now. <button type="button" onClick={() => void organizations.refetch()}>Try again</button></p> : null}
      {target ? <p className={styles.shareNote}>{kind === "team" ? "Everyone in the team, now and later." : "Everyone in the organization, now and later."}</p> : null}
    </> : <>
    <SegmentedControl className={styles.segments} size="sm" label="Share with" value={kind} onValueChange={value => set({ kind: value, targetId: "" })} options={[{ value: "account", label: "People" }, { value: "team", label: "Team" }, { value: "organization", label: "Organization" }]} />
    {kind === "account" ? <RecipientPicker value={recipient} onChange={setRecipient} text={text} onText={setText} disabled={busy} onSaveContact={setEditingContact} />
      : organizations.error ? <LoadNote error={organizations.error} what="your organizations" retry={organizations.refetch} />
      : organizations.isPending ? <p role="status" className={styles.shareText}>Loading…</p>
      : targets.length ? <>
        <Choice label={kind === "team" ? "Team" : "Organization"} placeholder={`Choose ${kind === "team" ? "a team" : "an organization"}`} value={targetId} onValueChange={value => set({ targetId: value })} options={targets.map(target => ({ value: target.id, label: kind === "team" ? `${target.name} · ${target.org_id}` : target.name }))} />
        <p className={styles.shareText}>{kind === "team" ? "Everyone in this team can open it, and anyone who joins later. People who leave lose it." : "Everyone in this organization can open it, and anyone who joins later."}</p>
      </>
      : <Alert tone="info" title={kind === "team" ? "You’re not in a team" : "You’re not in an organization"}>Switch to your work account to share with your team.</Alert>}
    </>}
    {small && !(kind === "account" ? recipient : target) ? null : <>
    <div className={styles.fields} data-small={small ? "" : undefined}>
      <Choice label="Access" value={rights} onValueChange={value => set({ rights: value })} disabled={!!minutes} options={accessOptions(folder, small)} />
      <Input label="Expires after (minutes)" type="number" min={1} max={43200} step={1} placeholder="No expiry" value={minutes} onChange={event => set({ minutes: event.target.value })} description={minutes ? "They can only view and download. The longest is 30 days." : undefined} />
    </div>
    <div className={styles.shareActions}>
      <Button type="submit" size={small ? "sm" : undefined} loading={busy} disabled={kind === "account" ? !recipient : (!target || !!organizations.error)}>Share{small ? "" : kind === "team" ? " with Team" : kind === "organization" ? " with Organization" : " Access"}</Button>
    </div>
    </>}
    </form>
    {editingContact ? <ContactEditor initial={editingContact} onClose={() => setEditingContact(null)} onSaved={setRecipient} /> : null}
  </section>;
}
