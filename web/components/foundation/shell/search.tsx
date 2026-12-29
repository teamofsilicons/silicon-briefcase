"use client";

/**
 * Briefcase's one search: files you can open, pages, accounts and commands. From 900px it is typed right in the top bar, and
 * the results drop down under it (Anil's V5 design, 2026-12-28). A phone has no room for that, so its icon opens the same search over the
 * whole screen. Over an open file on a wide screen it is a dialog. ⌘K and / open whichever is there.
 *
 * Files come from three places, put in order by rankFiles (lib/briefcase/search.ts): those this browser knows already, which
 * are there as you type; names in your drive that contain what was typed; and the service's search, which finds whole words
 * in names and contents everywhere you can open. Type, Person and Changed narrow all three. With one set, only files show, and
 * nothing needs to be typed. They clear when the search closes, so an old one never hides files.
 */
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { ArrowLeft, History, Search } from "lucide-react";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { Dialog, DialogClose, DialogContent } from "@teamofsilicons/silicon-ui/dialog";
import { SearchField } from "@teamofsilicons/silicon-ui/search-field";
import { drivesQuery } from "@/components/briefcase/drives-query";
import { FilterMenu, Filters } from "@/components/briefcase/file-filters";
import { FileIcon } from "@/components/briefcase/file-kind";
import { filesQuery } from "@/components/briefcase/files-query";
import { PeopleFilter } from "@/components/briefcase/people-filter";
import { usePeople } from "@/components/briefcase/people-query";
import { fileHref, fileLocation, systemFolder } from "@/lib/briefcase/directory";
import type { Person } from "@/lib/briefcase/people";
import { changedOptions, filterTerms, latestFiles, markWords, meets, NO_FILTERS, rankFiles, snippetParts, typedWords, typeOptions, type Found, type FoundEntry, type Hit, type Part, type SearchFilters } from "@/lib/briefcase/search";
import { message, type EntryPage, type SharedPage } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import { openedFiles } from "@/lib/client/opened-files";
import { keepSearch, recentSearches } from "@/lib/client/recent-searches";
import { setCommandPaletteOpen, useCommandPaletteOpen, type ShellCommand } from "@/lib/commands";
import { ApiError } from "@/lib/errors";
import styles from "./search.module.css";

type Option = { id: string; group: string; label: string; name?: Part[]; description?: string; inside?: Part[]; count?: string; icon?: ReactNode; shortcut?: string; stay?: boolean; file?: boolean; dim?: boolean; run: () => void };
type SearchProps = { accountUuid: string; commands: ShellCommand[]; go: (href: string) => void };

const FILES = "Files", RECENT_FILES = "Recent files", RECENT = "Recent searches";
const never = () => () => {};
const useApple = () => useSyncExternalStore(never, () => /mac|iphone|ipad/i.test(navigator.platform), () => true);

/** The top bar shows from 900px (shell.module.css). */
const WIDE = "(min-width: 900px)";
const onWidth = (changed: () => void) => { const wide = window.matchMedia(WIDE); wide.addEventListener("change", changed); return () => wide.removeEventListener("change", changed); };
const useWide = () => useSyncExternalStore(onWidth, () => window.matchMedia(WIDE).matches, () => false);

/** Every file and folder this browser has seen for this account, from the lists it holds and those opened before. */
function knownFiles(cache: QueryClient, accountUuid: string) {
  const opened = openedFiles(accountUuid), known = new Map<string, FoundEntry>(opened.map(({ entry }) => [entry.id, entry]));
  for (const [key, data] of cache.getQueriesData<InfiniteData<EntryPage | SharedPage>>({ queryKey: ["files"] })) {
    if (key[1] === "bin" || key[2] !== accountUuid) continue;
    for (const item of data?.pages.flatMap<EntryPage["items"][number] | SharedPage["items"][number]>(page => page.items) ?? []) {
      const entry = "entry" in item ? item.entry : item;
      // The lists are newer than what was kept when it was opened.
      if (entry.deleted_at) known.delete(entry.id); else if (!systemFolder(entry)) known.set(entry.id, entry);
    }
  }
  return { known: [...known.values()], opened: new Map(opened.map(({ entry, score }) => [entry.id, score])), order: opened.map(({ entry }) => entry.id) };
}
const NOTHING: ReturnType<typeof knownFiles> = { known: [], opened: new Map(), order: [] };

/** Whether something covers the bar, such as an open file. Then the search opens over it, in its dialog. */
let covered = false;
const useCovered = () => useSyncExternalStore(never, () => covered, () => false);
export function openSearch() {
  covered = [...document.querySelectorAll("[role='dialog']:not([popover], [aria-modal='false'], [data-radix-popper-content-wrapper] *), [role='alertdialog']")].some(layer => layer.getClientRects().length > 0);
  setCommandPaletteOpen(true);
}

/** A filter's menu is drawn outside the search, but it is part of it. */
const inMenu = (target: EventTarget | null) => target instanceof Element && !!target.closest("[data-radix-popper-content-wrapper]");

/** The service's search. One too old for filters refuses them, so it is asked for the words alone and `meets` does the rest. */
async function askSearch(q: string, filter: string, drive: string, signal: AbortSignal): Promise<{ items: Hit[] }> {
  const ask = (query: Record<string, string | undefined>) => api.get<{ items: Hit[] }>("/v1/search", { query: { ...query, q: q || undefined, limit: 20 }, signal });
  if (!filter && !drive) return ask({});
  try { return await ask({ filter: filter || undefined, drive: drive || undefined }); } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "invalid_query") throw error;
    return q ? ask({}) : { items: [] };
  }
}

const Marked = ({ parts }: { parts: Part[] }) => parts.map((part, index) => part.hit ? <mark key={index}>{part.text}</mark> : part.text);

export function SearchIconButton() {
  return <Button variant="ghost" size="sm" aria-label="Search" aria-haspopup="dialog" onClick={openSearch}><Search size={18} strokeWidth={2} aria-hidden="true" /></Button>;
}

/** The top bar's field, with the results under it. */
export function SearchBar(props: SearchProps) {
  const apple = useApple(), wide = useWide(), over = useCovered();
  const open = useCommandPaletteOpen() && wide && !over;
  const input = useRef<HTMLInputElement>(null);
  /** Where focus was when a key opened the search, to go back to. */
  const before = useRef<HTMLElement | null>(null);
  /** Only while it is open, as focus opens it, and never out of the next menu, opened while the last one was still closing. */
  const hold = () => { if (input.current?.closest("[data-open]") && !inMenu(document.activeElement)) input.current.focus(); };
  const { field, results, any } = useSearch({ ...props, open, leave: () => input.current?.blur(), hold });
  useEffect(() => {
    if (!open || document.activeElement === input.current) return;
    before.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    input.current?.focus();
    input.current?.select();
  }, [open]);
  // ⌘K a second time closes it and gives focus back.
  useEffect(() => {
    if (open || document.activeElement !== input.current) return;
    if (before.current?.isConnected) before.current.focus(); else input.current?.blur();
    before.current = null;
  }, [open]);
  return (
    <div role="search" className={styles.bar} data-open={open || undefined}
      // Another window coming to the front takes focus too, but the field still has it when you come back.
      onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) { hold(); setCommandPaletteOpen(false); } }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && !inMenu(event.relatedTarget) && document.activeElement !== input.current) { before.current = null; setCommandPaletteOpen(false); } }}>
      <SearchField ref={input} {...field} aria-expanded={open && any} aria-keyshortcuts={apple ? "Meta+K" : "Control+K"} onFocus={openSearch} onClick={openSearch} />
      {open || field.value ? null : <kbd className={styles.keys} aria-hidden="true">{apple ? "⌘K" : "Ctrl K"}</kbd>}
      {/* The field keeps focus while the results are used, so that leaving it is what closes them. */}
      {open ? <div className={styles.drop} onMouseDown={event => { if (!inMenu(event.target)) event.preventDefault(); }}>{results}</div> : null}
    </div>
  );
}

/** ⌘K for every width, the phone's full-screen search and the dialog over an open file. */
export function SearchDialog(props: SearchProps) {
  const open = useCommandPaletteOpen(), over = useCovered(), wide = useWide() && !over;
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (open) setCommandPaletteOpen(false); else openSearch();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <Dialog open={open && !wide} onOpenChange={setCommandPaletteOpen}>
      <DialogContent title="Search Briefcase" hideHeader placement="top" className={styles.dialog}>
        {open && !wide ? <SearchPanel {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function SearchPanel(props: SearchProps) {
  const input = useRef<HTMLInputElement>(null);
  const { field, results, any } = useSearch({ ...props, open: true, hold: () => { if (!inMenu(document.activeElement)) input.current?.focus(); } });
  return <div className={styles.panel}><div className={styles.field}><DialogClose asChild><Button variant="ghost" size="sm" className={styles.back} aria-label="Close search"><ArrowLeft size={18} strokeWidth={2} aria-hidden="true" /></Button></DialogClose><SearchField ref={input} autoFocus {...field} aria-expanded={any} /></div>{results}</div>;
}

function useSearch({ accountUuid, commands, go, open, leave, hold }: SearchProps & { open: boolean; leave?: () => void; hold?: () => void }) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [settled, setSettled] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const query = draft.trim();
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) { setWasOpen(open); if (!open) setFilters(NO_FILTERS); }
  const narrow = (change: Partial<SearchFilters>) => { setFilters(last => ({ ...last, ...change })); setActive(null); setEarly(""); };
  const filtered = !!(filters.type || filters.from || filters.changed), terms = filterTerms(filters);
  // Nothing typed asks for nothing, even in the moment before the last words are let go.
  const words = query ? settled : "";
  useEffect(() => { const timer = setTimeout(() => setSettled(query), 200); return () => clearTimeout(timer); }, [query]);
  const drives = useQuery(drivesQuery(accountUuid));
  const files = useQuery({
    queryKey: ["search", accountUuid, words, terms, filters.from],
    queryFn: ({ signal }) => askSearch(words, terms, filters.from, signal),
    enabled: open && (!!words || filtered),
    // Keep the last files in place while the next ones load, so the list doesn't blink with each letter.
    placeholderData: previous => previous,
  });
  const cache = useQueryClient();
  // What changed lately in your drive, asked for as the search opens so it is there by the first letters.
  const lately = useInfiniteQuery({ ...filesQuery({ mode: "recent", account: { uuid: accountUuid } }), enabled: open });
  const { known, opened, order } = useMemo(() => open || lately.data ? knownFiles(cache, accountUuid) : NOTHING, [cache, accountUuid, open, lately.data]);
  // The search finds whole words only. Filtering names finds parts of words too, in your own drive or the chosen person's.
  const typed = typedWords(words), byName = typed.join("").length > 1 || (!words && filtered);
  const nameFilter = [...typed.map(word => `name:'${word}'`), terms].filter(Boolean).join(" ") || "last:20";
  const names = useQuery({
    queryKey: ["search-names", accountUuid, nameFilter, filters.from],
    queryFn: ({ signal }) => api.get<EntryPage>("/v1/entries", { query: { filter: nameFilter, drive: filters.from && filters.from !== accountUuid ? filters.from : undefined }, signal }),
    enabled: open && byName,
    placeholderData: previous => previous,
  });
  const unsettled = !!query && query !== settled;
  const waitingNames = unsettled || (byName && (names.isPlaceholderData || names.isPending));
  const waiting = (!!query || filtered) && (unsettled || files.isPlaceholderData || files.isPending || waitingNames);

  // Every typed word starts a word of the name or keywords, so a short search doesn't bury files under most pages.
  const said = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches: Option[] = !query || filtered ? [] : commands
    .filter(command => {
      const own = [command.label, command.description, ...(command.keywords ?? [])].join(" ").toLowerCase().split(/[\s·@:/.-]+/);
      return said.every(word => own.some(part => part.startsWith(word)) || command.description?.toLowerCase().includes(word));
    })
    .map(command => ({ ...command, group: command.group ?? "Actions" }));
  const fits = (entry: FoundEntry) => !filtered || meets(entry, filters);
  const named = (names.data?.items ?? []).filter(entry => fits(entry) && !(filtered && systemFolder(entry))), answers = files.error ? [] : (files.data?.items ?? []).filter(item => fits(item.entry));
  const ranked = query ? rankFiles({ query, known: known.filter(fits), opened, named, hits: answers, done: !waiting })
    : filtered ? latestFiles([...known.filter(fits), ...named, ...answers.map(item => item.entry)]) : [];
  const fileOption = (entry: FoundEntry, group: string, found?: Found): Option => ({
    id: `file.${entry.id}`, group, file: true, label: entry.name, name: found && query ? markWords(entry.name, query) : undefined,
    description: fileLocation(entry, drives.data?.items),
    // The words around it, where the name does not say why it is here.
    inside: found?.how === "inside" && found.hit?.snippets?.[0] ? snippetParts(found.hit.snippets[0]) : undefined,
    count: found?.hit?.content_hits ? `${found.hit.content_hits} ${found.hit.content_hits === 1 ? "match" : "matches"} inside` : found?.how === "inside" && found.hit?.snippets?.length ? "Found inside" : undefined,
    icon: <FileIcon entry={entry} />,
    // Found inside for the words before these, so it may be on its way out.
    dim: waiting && found?.how === "inside",
    run: () => { if (found && query) keepSearch(accountUuid, query); go(fileHref(entry, drives.data?.items)); },
  });
  const hits = ranked.map(found => fileOption(found.entry, FILES, found));
  // Those you opened, latest first, then what changed last.
  const place = new Map(order.map((entry, index) => [entry, index]));
  const recentFiles = open && !query && !filtered ? known.filter(entry => entry.type === "file" || place.has(entry.id))
    .sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity) || (Date.parse(b.updated_at ?? "") || 0) - (Date.parse(a.updated_at ?? "") || 0))
    .slice(0, 5).map(entry => fileOption(entry, RECENT_FILES)) : [];
  const recent: Option[] = open && !query && !filtered ? recentSearches(accountUuid).map(search => ({
    id: `recent.${search}`, group: RECENT, label: search, icon: <History size={16} strokeWidth={2} />, stay: true, run: () => { setDraft(search); setSettled(search); setActive(null); },
  })) : [];
  // Files first, as they are what people come for (Anil, 2026-12-28). Pages and commands follow.
  const options = [...recentFiles, ...recent, ...hits, ...matches];
  const groups = [...new Set(options.map(option => option.group))];
  const found = options.findIndex(option => option.id === active);
  // The first row is chosen for you once nothing can come in above it, so Enter opens the row you saw.
  const sure = !waiting || ranked[0]?.how === "known" || (ranked[0]?.how === "name" && !waitingNames);
  const index = found >= 0 ? found : query && options.length && sure ? 0 : -1;
  const activeId = index >= 0 ? `${id}-${options[index]!.id}` : undefined;
  useEffect(() => { if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" }); }, [activeId]);

  // Enter pressed before that waits for the answer, for these words only.
  const [early, setEarly] = useState("");
  const answer = useEffectEvent(() => { if (options[index]) choose(options[index]); });
  useEffect(() => { if (early && early === query && !waiting) answer(); }, [early, query, waiting]);

  function choose(option: Option) {
    if (option.stay) return option.run();
    leave?.();
    setCommandPaletteOpen(false);
    setDraft("");
    setActive(null);
    setEarly("");
    // Once it has started to close, so focus is back before the page changes.
    requestAnimationFrame(option.run);
  }

  function onKeyDown(event: KeyboardEvent) {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (event.key === "Escape") {
      // The browser would empty the field; this only closes it.
      event.preventDefault();
      setCommandPaletteOpen(false);
    } else if (step && options.length) {
      event.preventDefault();
      const next = index < 0 ? (step > 0 ? 0 : options.length - 1) : Math.max(0, Math.min(options.length - 1, index + step));
      setActive(options[next]!.id);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const option = options[index];
      if (option && !option.dim) choose(option); else if (waiting) setEarly(query);
    }
  }

  const field = {
    hideLabel: true, label: "Search Briefcase", placeholder: "Search files and what’s inside", value: draft,
    onValueChange: (value: string) => { setDraft(value); setActive(null); setEarly(""); setCommandPaletteOpen(true); },
    autoComplete: "off", autoCapitalize: "none", spellCheck: false, maxLength: 512,
    role: "combobox", "aria-autocomplete": "list", "aria-controls": `${id}-list`, "aria-activedescendant": activeId, onKeyDown,
  } as const;

  // Whose files: yours, your Silicons' and those of people who share with you, in that order until you search.
  const people = usePeople(open);
  const owners = useMemo(() => {
    const known = (drives.data?.items ?? []).map(({ owner, relation }): Person => ({ uuid: owner.uuid, id: owner.id ?? "", kind: owner.kind, display_name: owner.display_name, pfp_url: owner.pfp_url, received: relation === "own" ? Infinity : 0 }));
    return [...known, ...(people.data?.items ?? []).filter(person => person.received && !known.some(({ uuid }) => uuid === person.uuid))];
  }, [drives.data, people.data]);

  const results = (<>
    <div className={styles.filters}>
      <Filters label="Filter files" active={filtered} onClear={() => { narrow(NO_FILTERS); hold?.(); }}>
        <FilterMenu label="Type" any="Any type" value={filters.type} options={typeOptions} onChange={type => narrow({ type })} onClosed={hold} />
        <PeopleFilter label="Person" people={owners} loading={people.isPending} value={filters.from} onChange={from => narrow({ from })} onClosed={hold} />
        <FilterMenu label="Changed" any="Any time" value={filters.changed} options={changedOptions} onChange={changed => narrow({ changed })} onClosed={hold} />
      </Filters>
    </div>
    <div className={styles.results}>
      <div id={`${id}-list`} role="listbox" aria-label="Results" aria-busy={waiting}>
        {groups.map(group => (
          <div key={group} role="group" aria-label={group} className={styles.group}>
            {/* Files alone need no heading: they are what was searched for. */}
            {groups.length > 1 || group !== FILES ? <span className={styles.heading} aria-hidden="true">{group}</span> : null}
            {options.filter(option => option.group === group).map(option => (
              <button key={option.id} id={`${id}-${option.id}`} type="button" role="option" tabIndex={-1} aria-selected={options[index]?.id === option.id}
                className={styles.option} data-file={option.file} data-dim={option.dim || undefined} onPointerMove={() => setActive(option.id)} onClick={() => choose(option)}>
                <span className={styles.icon} aria-hidden="true">{option.icon}</span>
                <span className={styles.words}>
                  <span className={styles.label}>{option.name ? <Marked parts={option.name} /> : option.label}</span>
                  {option.description || option.inside ? <span className={styles.description}>
                    {option.description ? <span>{option.description}</span> : null}
                    {option.inside ? <span className={styles.inside}><Marked parts={option.inside} /></span> : null}
                  </span> : null}
                </span>
                {option.count ? <span className={styles.count}>{option.count}</span> : null}
                {option.shortcut ? <kbd className={styles.shortcut} aria-hidden="true">{option.shortcut}</kbd> : null}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div role="status" className={styles.status}>
        {!query && !filtered ? null
          : files.error && !waiting ? <><span>Couldn’t search your files. {message(files.error)}</span><Button variant="secondary" size="xs" onClick={() => { hold?.(); void files.refetch(); }}>Try again</Button></>
          : waiting ? hits.length ? null : "Searching files…"
          : hits.length ? null : matches.length ? "No matching files" : !query ? "No files match these filters"
          : <span className={styles.nothing}><span>Nothing matches “{query}”{filtered ? " with these filters" : ""}</span><span>{filtered ? "Try fewer filters, or check the spelling." : "Check the spelling, or try a word from inside the file."}</span></span>}
      </div>
    </div>
  </>);
  return { field, results, any: !!query || filtered || options.length > 0 };
}
