"use client";

/**
 * Contacts: the account's Silicon Contacts address book in Briefcase, on Accounts' page rules (the page bar and the
 * contacts with their photo, name and trust), and the dialog that adds or edits one. A contact opens the
 * files they share with you.
 */
import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, PencilLine, Plus, Share2, Unplug } from "lucide-react";
import { AccountMenuItem, AccountMenuSeparator } from "@teamofsilicons/silicon-ui/account-menu";
import { Alert } from "@teamofsilicons/silicon-ui/alert";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { Input } from "@teamofsilicons/silicon-ui/input";
import { SearchField } from "@teamofsilicons/silicon-ui/search-field";
import { Dialog, DialogContent } from "@teamofsilicons/silicon-ui/dialog";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { ColumnRow, Columns, SectionSkeleton } from "@/components/foundation/page/rows";
import { Start } from "@/components/foundation/page/start";
import { LoadFailed, LoadNote } from "@/components/foundation/feedback/load-failed";
import { AccountChip } from "@/components/foundation/account/account-chip";
import { api } from "@/lib/client/api";
import { notify } from "@/lib/notify";
import { message } from "@/lib/briefcase/types";
import { contactPerson, matchesPerson, type Contact, type Person } from "@/lib/briefcase/people";
import contactsArt from "./art/contacts.webp";
import searchArt from "./art/search.webp";
import { useContacts } from "./people-query";
import { FilterMenu } from "./file-filters";
import { PersonAvatar, shownName } from "./person-label";
import { RecipientPicker } from "./recipient-picker";
import { RowMenu } from "./row-menu";
import styles from "./people.module.css";

/** A list this short is read, not searched. */
const FEW = 8;
const icon = { size: 16, strokeWidth: 2, "aria-hidden": true } as const;
const CONTACTS_SITE = "https://contacts.teamofsilicons.com/";

export function ContactEditor({ initial, onClose, onSaved }: { initial?: Person; onClose: () => void; onSaved?: (person: Person) => void }) {
  const cache = useQueryClient();
  const [person, setPerson] = useState<Person | null>(initial ?? null);
  const [name, setName] = useState(initial?.display_name ?? "");
  const [trust, setTrust] = useState(String(initial?.contact?.trust ?? 1));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault(); event.stopPropagation();
    if (!person) return;
    setBusy(true); setError("");
    try {
      const level = Number(trust);
      if (!Number.isInteger(level) || level < 1 || level > 255) throw new Error("Choose a trust level from 1 to 255.");
      const contact = await api.post<Contact>("/v1/contacts", { id: person.uuid, name: name.trim(), trust: level });
      await Promise.all([cache.invalidateQueries({ queryKey: ["contacts"] }), cache.invalidateQueries({ queryKey: ["people"] }), cache.invalidateQueries({ queryKey: ["recipient"] }), cache.invalidateQueries({ queryKey: ["files", "shared"] })]);
      onSaved?.(contactPerson(contact)); notify.success("Contact saved"); onClose();
    } catch (failure) { setError(message(failure)); } finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent title={initial?.contact ? "Edit Contact" : "Add Contact"} description="Choose a name and how much you trust them.">
      <form className={styles.form} onSubmit={event => void save(event)}>
        {initial ? <AccountChip account={person ?? initial} /> : <RecipientPicker value={person} disabled={busy} onChange={value => { setPerson(value); if (value) { setName(value.display_name || value.id); setTrust(String(value.contact?.trust ?? 1)); } }} />}
        <Input label="Saved name" value={name} onChange={event => setName(event.target.value)} required maxLength={200} disabled={busy} />
        <Input label="Trust level" type="number" min={1} max={255} step={1} value={trust} onChange={event => setTrust(event.target.value)} required description="A bigger number means more trust. The most is 255." disabled={busy} />
        <div className={styles.presets}>
          <Button type="button" variant="secondary" size="xs" onClick={() => setTrust("1")}>In Contacts · 1</Button>
          <Button type="button" variant="secondary" size="xs" onClick={() => setTrust("2")}>Trusted · 2</Button>
        </div>
        {error ? <Alert tone="danger" title="Couldn’t save this contact">{error}</Alert> : null}
        <div className={styles.dialogActions}>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!person || !name.trim()} loading={busy}>Save Contact</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

export function ContactsPage() {
  const contacts = useContacts();
  const cache = useQueryClient();
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [editing, setEditing] = useState<Person | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function connect(enabled: boolean) {
    setBusy(true); setFailure("");
    try {
      await api.put("/v1/contacts/connection", { enabled });
      // Clear private contact projections, including previously resolved recipient pictures.
      cache.removeQueries({ queryKey: ["recipient"] });
      cache.removeQueries({ queryKey: ["people"] });
      await Promise.all([cache.invalidateQueries({ queryKey: ["contacts"] }), cache.invalidateQueries({ queryKey: ["files", "shared"] })]);
    } catch (error) { setFailure(message(error)); } finally { setBusy(false); }
  }
  const items = (contacts.data?.items ?? []).map(contactPerson).filter(person => (!kind || person.kind === kind) && matchesPerson(person, search)).sort((a, b) => (b.contact?.trust ?? 0) - (a.contact?.trust ?? 0) || (a.display_name || a.id).localeCompare(b.display_name || b.id));
  return <>
    <PageBar title="Contacts" actions={contacts.data?.connected ? <>
      <Button size="sm" onClick={() => setEditing("new")}><Plus size={16} strokeWidth={2} aria-hidden="true" />Add Contact</Button>
      <RowMenu name="Silicon Contacts">
        <AccountMenuItem icon={<Share2 {...icon} />} href="/shared?contacts=saved">Files from contacts</AccountMenuItem>
        <AccountMenuItem icon={<ArrowUpRight {...icon} />} href={CONTACTS_SITE} target="_blank" rel="noreferrer">Open Silicon Contacts</AccountMenuItem>
        <AccountMenuSeparator />
        <AccountMenuItem icon={<Unplug {...icon} />} onClick={() => { if (!busy) void connect(false); }}>Disconnect Contacts</AccountMenuItem>
      </RowMenu>
    </> : undefined} />
    <Page>
      {failure ? <Alert tone="danger" title="That didn’t work" onDismiss={() => setFailure("")}>{failure}</Alert> : null}
      {contacts.error ? contacts.data ? <LoadNote error={contacts.error} what="your latest contacts" retry={contacts.refetch} />
        : <LoadFailed error={contacts.error} what="your contacts" retry={contacts.refetch} /> : null}
      {contacts.isPending ? <SectionSkeleton rows={3} label="Loading contacts" />
        : contacts.data?.connected === false ? (
          <Start image={contactsArt} title="Bring your contacts into Briefcase" description="See the people you know when you share files."
            note={<>Want a look first? <a href={CONTACTS_SITE} target="_blank" rel="noreferrer">Open Silicon Contacts</a></>}>
            <Button size="sm" loading={busy} onClick={() => void connect(true)}>Connect Silicon Contacts</Button>
          </Start>
        ) : contacts.data?.connected ? <>
          {contacts.data.items.length > FEW ? <div className={styles.toolbar}>
            <SearchField hideLabel label="Search contacts" placeholder="Name or ID" value={search} onValueChange={setSearch} />
            <FilterMenu label="Type" any="Carbons and Silicons" value={kind} onChange={setKind} options={[{ value: "carbon", label: "Carbons" }, { value: "silicon", label: "Silicons" }]} />
          </div> : null}
          {items.length ? (
            <Columns label="Your contacts" heads={["Name", "ID", "Trust"]}>
              {items.map(person => {
                const name = shownName(person);
                return <ColumnRow key={person.uuid} href={`/shared?from=${encodeURIComponent(person.uuid)}`} lead={<PersonAvatar person={person} />} title={name} id={person.id} end={<><span className={styles.trustWord}>Trust </span>{person.contact?.trust}</>} label={`${name}, trust ${person.contact?.trust}, files they share with you`}>
                  <RowMenu name={name}><AccountMenuItem icon={<PencilLine size={16} strokeWidth={2} aria-hidden="true" />} onClick={() => setEditing(person)}>Edit contact</AccountMenuItem></RowMenu>
                </ColumnRow>;
              })}
            </Columns>
          ) : contacts.data.items.length ? <Start as="empty" image={searchArt} title="No matching contacts" description="Try another name or ID." />
            : <Start as="empty" image={contactsArt} title="Add someone you work with" description="Save people and Silicons here to share with them faster." />}
        </> : null}
      {editing ? <ContactEditor initial={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} /> : null}
    </Page>
  </>;
}
