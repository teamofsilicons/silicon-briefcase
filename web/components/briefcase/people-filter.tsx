"use client";

/**
 * The filter for who shared a file. Up to eight people are a plain list. With more, however many, a search comes first and
 * only those who share with you most are listed until something is typed, as in Google Drive (Anil, 2026-12-28).
 */
import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { Check } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@teamofsilicons/silicon-ui/popover";
import { SearchField } from "@teamofsilicons/silicon-ui/search-field";
import { findSharers, type Person } from "@/lib/briefcase/people";
import { FilterButton } from "./file-filters";
import { PersonAvatar, shownName, usePerson } from "./person-label";
import styles from "./file-filters.module.css";

const FEW = 8;
/** Before anything is typed: enough to recognise someone, and short enough to take in at a glance. */
const FIRST = 5;

/** Photo, name and ID. A name or photo the people list lacks is looked up for the few rows on screen, never for everyone. */
function Who({ person: known }: { person: Person }) {
  const person = usePerson(known, true);
  return <>
    <PersonAvatar person={person} />
    <span className={styles.who}><span>{shownName(person)}</span><span>{person.id}</span></span>
  </>;
}

function People({ people, loading, value, onChoose }: { people: Person[]; loading: boolean; value: string; onChoose: (value: string) => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const [active, setActive] = useState(-1);
  const many = people.length > FEW, searching = many && !!text.trim();
  const found = findSharers(people, searching ? text : "");
  // The person in use is always there to see, even if they rarely share.
  const chosen = searching ? undefined : found.find(person => person.uuid === value);
  const shown = searching ? found.slice(0, FEW) : [...(chosen ? [chosen] : []), ...found.filter(person => person !== chosen)].slice(0, many ? FIRST : FEW);
  const rows = [...(searching ? [] : [null]), ...shown];
  useEffect(() => { if (active >= 0) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" }); }, [active, id]);
  function onKeyDown(event: KeyboardEvent) {
    if (!rows.length || !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Enter") { if (active >= 0) onChoose(rows[active]?.uuid ?? ""); }
    else setActive(event.key === "ArrowDown" ? (active + 1) % rows.length : (active <= 0 ? rows.length : active) - 1);
  }
  return <>
    {/* The people can come after the panel opens, so the search takes focus when it appears. */}
    {many ? <SearchField autoFocus label="Search people" hideLabel placeholder="Search people" value={text} onValueChange={next => { setText(next); setActive(next.trim() ? 0 : -1); }} onKeyDown={onKeyDown}
      role="combobox" aria-expanded={rows.length > 0} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={active >= 0 && active < rows.length ? `${id}-${active}` : undefined}
      autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={200} /> : null}
    <ul id={`${id}-list`} role="listbox" aria-label="People" className={styles.people}
      {...many ? {} : { tabIndex: 0, onKeyDown, "aria-activedescendant": active >= 0 ? `${id}-${active}` : undefined }}>
      {rows.map((person, index) => (
        <li key={person?.uuid ?? "anyone"} id={`${id}-${index}`} role="option" aria-selected={(person?.uuid ?? "") === value} data-active={index === active || undefined} className={styles.person}
          onMouseDown={event => event.preventDefault()} onPointerMove={() => { if (active !== index) setActive(index); }} onClick={() => onChoose(person?.uuid ?? "")}>
          {person ? <Who person={person} /> : <span className={styles.who}><span>Anyone</span></span>}
          {(person?.uuid ?? "") === value ? <Check size={16} strokeWidth={2} aria-hidden="true" /> : null}
        </li>
      ))}
    </ul>
    <p role="status" className={loading || (searching && !shown.length) ? styles.more : "sr-only"}>
      {loading ? "Loading people…" : searching && !shown.length ? `No one matches “${text.trim()}”.` : `${found.length} ${found.length === 1 ? "person" : "people"}`}
    </p>
  </>;
}

/** `onClosed` takes focus once the panel closes, in place of its button. */
export function PeopleFilter({ label, people, loading, value, onChange, onClosed }: { label: string; people: Person[]; loading: boolean; value: string; onChange: (value: string) => void; onClosed?: () => void }) {
  const [open, setOpen] = useState(false);
  const chosen = usePerson(people.find(person => person.uuid === value) ?? { uuid: value, id: "", kind: "carbon" }, !!value);
  const shown = !value ? undefined : chosen.id || chosen.display_name ? shownName(chosen) : "Selected";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><FilterButton label={label} shown={shown} /></PopoverTrigger>
      <PopoverContent align="start" aria-label={label} className={styles.peoplePanel} onCloseAutoFocus={onClosed && (event => { event.preventDefault(); onClosed(); })}>
        <People people={people} loading={loading} value={value} onChoose={next => { onChange(next); setOpen(false); }} />
      </PopoverContent>
    </Popover>
  );
}
