/** Which files a search offers and in what order, and what it shows of a match. */
import { distance, normalized } from "./match";
import { fileFields } from "./file-filters";
import { fileKind } from "./file-kinds";
import type { Entry } from "./types";

/** What the search needs of a file or folder. */
export type FoundEntry = Pick<Entry, "id" | "name" | "path" | "type" | "org_id" | "content_type"> & { updated_at?: string | null; render?: string | null };
/** One answer of the service's search. */
export type Hit = { entry: Entry; filename_match: boolean; content_hits: number; snippets?: string[] };
export type Found = { entry: FoundEntry; hit?: Hit; how: "known" | "name" | "inside" | "near" };

/** What a search is narrowed to. `type` is a term of the service's filter language, `from` the account whose files they are. */
export type SearchFilters = { type: string; from: string; changed: string };
export const NO_FILTERS: SearchFilters = { type: "", from: "", changed: "" };
export const typeOptions = fileFields.find(field => field.id === "type")!.options;
export const changedOptions = [
  { value: "today", label: "Today" }, { value: "week", label: "Last 7 days" }, { value: "month", label: "Last 30 days" }, { value: "year", label: "This year" },
];

/** The first moment of a choice, in the person's own days. */
function since(changed: string, now: Date): Date | null {
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  return changed === "today" ? new Date(year, month, day) : changed === "week" ? new Date(year, month, day - 6) : changed === "month" ? new Date(year, month, day - 29) : changed === "year" ? new Date(year, 0, 1) : null;
}

/** The service's words for the type and the time. Its days are UTC, so the day asked for can start a little early; `meets` trims that. */
export function filterTerms({ type, changed }: SearchFilters, now = new Date()): string {
  const from = since(changed, now);
  return [type, from ? `after:${from.toISOString().slice(0, 10).split("-").reverse().join("-")}` : ""].filter(Boolean).join(" ");
}

/** Whether a file meets the filters. Needed for files this browser knows, and for a service too old to filter its own search. */
export function meets(entry: FoundEntry, { type, from, changed }: SearchFilters, now = new Date()): boolean {
  if (from && entry.org_id !== from) return false;
  const first = since(changed, now);
  if (first && !(Date.parse(entry.updated_at ?? "") >= first.getTime())) return false;
  if (!type) return true;
  const kind = fileKind(entry);
  if (type === "is:folder" || kind === "folder") return type === "is:folder" && kind === "folder";
  if (entry.render) return type === `is:${entry.render}`;
  return type === "is:document" ? ["document", "note", "book"].includes(kind) : type === `is:${kind}`;
}

/** With filters and nothing typed: the files that meet them, last changed first. */
export function latestFiles(entries: FoundEntry[]): Found[] {
  const seen = new Map(entries.map(entry => [entry.id, entry]));
  return [...seen.values()].sort((a, b) => (Date.parse(b.updated_at ?? "") || 0) - (Date.parse(a.updated_at ?? "") || 0) || a.name.localeCompare(b.name)).slice(0, 20).map(entry => ({ entry, how: "known" }));
}

const wordsOf = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
export const typedWords = (query: string) => wordsOf(normalized(query)).slice(0, 8).map(word => word.slice(0, 60));

/** How well a name answers what was typed. 5: it is the name. 4: the name starts with it. 3: each word starts a word of the
 *  name. 2: each word is somewhere in it. 1: some words name the folders it is in. 0: no answer. */
export function nameScore(entry: Pick<FoundEntry, "name" | "path">, query: string): number {
  const words = typedWords(query), typed = words.join(" ");
  if (!words.length) return 0;
  const name = normalized(entry.name), parts = wordsOf(name), plain = parts.join(" ");
  if (plain === typed || wordsOf(name.replace(/\.[^.]+$/, "")).join(" ") === typed) return 5;
  if (plain.startsWith(typed)) return 4;
  if (words.every(word => parts.some(part => part.startsWith(word)))) return 3;
  if (words.every(word => name.includes(word))) return 2;
  const path = normalized(entry.path);
  return words.some(word => name.includes(word)) && words.every(word => path.includes(word)) ? 1 : 0;
}

/** Whether every typed word is nearly a word of the name, or nearly how one starts. Three letters or fewer are too little to guess from. */
export function nearly(name: string, query: string): boolean {
  const words = typedWords(query), parts = wordsOf(normalized(name));
  return words.some(word => word.length > 3) && words.every(word => {
    const edits = word.length >= 7 ? 2 : word.length > 3 ? 1 : 0;
    return parts.some(part => {
      if (part.startsWith(word)) return true;
      for (let size = Math.max(1, word.length - edits); size <= Math.min(part.length, word.length + edits); size++) if (distance(word, part.slice(0, size)) <= edits) return true;
      return false;
    });
  });
}

/**
 * The files for a search, best first. Files this browser already knows are ready as you type, so they lead, and what the
 * service adds goes under them and never moves them. Names come before words inside files. Between equal names, the one
 * opened most and latest wins, then the one changed last. Near misses show only once the service has answered and no name
 * was right.
 */
export function rankFiles({ query, known, opened, named, hits, done }: {
  query: string; known: FoundEntry[]; opened: ReadonlyMap<string, number>; named: FoundEntry[]; hits: Hit[]; done: boolean;
}): Found[] {
  const found = new Map<string, Found>(), hit = new Map(hits.map(item => [item.entry.id, item]));
  const best = (entries: FoundEntry[]) => entries.map(entry => ({ entry, score: nameScore(entry, query) })).filter(({ score }) => score > 0).sort((a, b) =>
    b.score - a.score
    || (opened.get(b.entry.id) ?? 0) - (opened.get(a.entry.id) ?? 0)
    || (Date.parse(b.entry.updated_at ?? "") || 0) - (Date.parse(a.entry.updated_at ?? "") || 0)
    || a.entry.name.length - b.entry.name.length || a.entry.name.localeCompare(b.entry.name)).map(({ entry }) => entry);
  const add = (entry: FoundEntry, how: Found["how"]) => { if (!found.has(entry.id)) found.set(entry.id, { entry, how, hit: hit.get(entry.id) }); };
  for (const entry of best(known)) add(entry, "known");
  for (const entry of best([...named, ...hits.map(item => item.entry)])) add(entry, "name");
  for (const item of hits) if (item.filename_match) add(item.entry, "name");
  const names = found.size;
  for (const item of hits) add(item.entry, "inside");
  if (done && !names) for (const entry of known.filter(({ name }) => nearly(name, query)).slice(0, 5)) add(entry, "near");
  return [...found.values()].slice(0, 20);
}

export type Part = { text: string; hit: boolean };

/** A name in parts, with every typed word marked wherever it stands. */
export function markWords(text: string, query: string): Part[] {
  const words = wordsOf(query).sort((a, b) => b.length - a.length);
  if (!words.length) return [{ text, hit: false }];
  // The words hold only letters and numbers, so none can be read as a pattern. Split keeps what matched, at odd places.
  return text.split(new RegExp(`(${words.join("|")})`, "giu")).map((part, index) => ({ text: part, hit: index % 2 === 1 })).filter(part => part.text);
}

/** The service marks matches in a snippet with <b>. Everything else in it is the file's own text, tags included. */
export function snippetParts(snippet: string): Part[] {
  return snippet.replace(/\s+/g, " ").trim().split(/<b>(.*?)<\/b>/).map((text, index) => ({ text, hit: index % 2 === 1 })).filter(part => part.text);
}
