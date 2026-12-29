import { test } from "node:test";
import assert from "node:assert/strict";
import { filterTerms, latestFiles, markWords, meets, NO_FILTERS, rankFiles, snippetParts, type FoundEntry, type Hit } from "../lib/briefcase/search";

const shown = (parts: { text: string; hit: boolean }[]) => parts.map(({ text, hit }) => hit ? `[${text}]` : text).join("");

test("typed words are marked in a name, whatever their case, and nothing typed is read as a pattern", () => {
  assert.equal(shown(markWords("Pricing model v4.xlsx", "pricing v4")), "[Pricing] model [v4].xlsx");
  assert.equal(shown(markWords("a.b (1).txt", ".* (1)")), "a.b ([1]).txt");
  assert.equal(shown(markWords("Plan.md", "  ")), "Plan.md");
  assert.equal(shown(markWords("Résumé.pdf", "résumé")), "[Résumé].pdf");
});

test("a snippet marks only what the service marked", () => {
  assert.equal(shown(snippetParts("the <b>pricing</b>\n  page <i>and</i> <b>price</b>")), "the [pricing] page <i>and</i> [price]");
});

const file = (name: string, extra: Partial<FoundEntry> = {}): FoundEntry => ({ id: name, name, path: name, type: "file", org_id: "o", content_type: null, ...extra });
const hit = (entry: FoundEntry, filename_match: boolean, content_hits = 0): Hit => ({ entry: entry as Hit["entry"], filename_match, content_hits });
const order = (query: string, given: Partial<Parameters<typeof rankFiles>[0]>) => rankFiles({ query, known: [], opened: new Map(), named: [], hits: [], done: true, ...given }).map(found => found.entry.name);

test("first letters find a file, and the closer the name the higher it is", () => {
  const known = [file("Old pricing.md"), file("Repricing.md"), file("Pricing.xlsx"), file("Pricing model.xlsx"), file("Notes.md")];
  assert.deepEqual(order("pric", { known }), ["Pricing.xlsx", "Pricing model.xlsx", "Old pricing.md", "Repricing.md"]);
  assert.deepEqual(order("pricing", { known })[0], "Pricing.xlsx");
  assert.deepEqual(order("mod pri", { known }), ["Pricing model.xlsx"]);
  assert.deepEqual(order("resume", { known: [file("Résumé.pdf")] }), ["Résumé.pdf"]);
  // A folder's name helps, but only together with the file's own.
  const logo = file("Logo.png", { path: "Brand refresh/Logo.png" });
  assert.deepEqual(order("brand logo", { known: [logo] }), ["Logo.png"]);
  assert.deepEqual(order("brand", { known: [logo] }), []);
  assert.deepEqual(order("...", { known }), []);
});

test("between equal names, what you open most wins, then what changed last", () => {
  const known = [file("Plan a.md", { updated_at: "2026-12-01" }), file("Plan b.md", { updated_at: "2026-12-20" }), file("Plan c.md")];
  assert.deepEqual(order("plan", { known }), ["Plan b.md", "Plan a.md", "Plan c.md"]);
  assert.deepEqual(order("plan", { known, opened: new Map([["Plan c.md", 2]]) }), ["Plan c.md", "Plan b.md", "Plan a.md"]);
});

test("what the service adds never moves what is already there, and names come before words inside", () => {
  const known = [file("My report.md")], named = [file("Report.pdf")];
  const hits = [hit(file("Report.pdf"), true), hit(file("Shared report.md"), true, 3), hit(file("Minutes.md"), false, 9)];
  assert.deepEqual(order("report", { known }), ["My report.md"]);
  assert.deepEqual(order("report", { known, named, hits }), ["My report.md", "Report.pdf", "Shared report.md", "Minutes.md"]);
});

test("a typo still finds the file, once nothing else did", () => {
  const known = [file("Pricing model.xlsx"), file("Printing.md"), file("Interview.md")];
  for (const typo of ["pricng", "pircing", "priicng model", "prcing"]) assert.ok(order(typo, { known }).includes("Pricing model.xlsx"), typo);
  assert.deepEqual(order("pricng", { known, done: false }), []);
  assert.deepEqual(order("intreview", { known }), ["Interview.md"]);
  assert.deepEqual(order("pricing", { known }), ["Pricing model.xlsx"]);
  assert.deepEqual(order("prx", { known }), []);
  assert.deepEqual(order("zebra", { known }), []);
});

test("a filter keeps the right kind of file, from the right person and time", () => {
  const now = new Date(2026, 11, 28, 15);
  const made = (name: string, more: Partial<FoundEntry> = {}): FoundEntry => ({ id: name, name, path: name, type: "file", org_id: "you", content_type: null, updated_at: new Date(2026, 11, 28, 1).toISOString(), ...more });
  const only = (filters: Partial<typeof NO_FILTERS>, ...entries: FoundEntry[]) => entries.filter(entry => meets(entry, { ...NO_FILTERS, ...filters }, now)).map(entry => entry.name);
  const all = [made("a.png"), made("b.pdf"), made("c.md"), made("d", { type: "folder" }), made("e.mp4"), made("f", { render: "image" })];
  assert.deepEqual(only({ type: "is:image" }, ...all), ["a.png", "f"]);
  assert.deepEqual(only({ type: "is:document" }, ...all), ["b.pdf", "c.md"]);
  assert.deepEqual(only({ type: "is:folder" }, ...all), ["d"]);
  assert.deepEqual(only({ from: "robin" }, made("mine"), made("theirs", { org_id: "robin" })), ["theirs"]);
  const days = [28, 27, 22, 21].map(day => made(String(day), { updated_at: new Date(2026, 11, day, 0, 0, 1).toISOString() }));
  assert.deepEqual(only({ changed: "today" }, ...days), ["28"]);
  assert.deepEqual(only({ changed: "week" }, ...days, made("unknown", { updated_at: null })), ["28", "27", "22"]);
  assert.equal(filterTerms({ ...NO_FILTERS, type: "is:image" }, now), "is:image");
  assert.match(filterTerms({ ...NO_FILTERS, type: "is:image", changed: "week" }, now), /^is:image after:2[12]-12-2026$/);
  assert.equal(filterTerms(NO_FILTERS, now), "");
  assert.deepEqual(latestFiles([days[2]!, days[0]!, days[0]!, days[1]!]).map(found => found.entry.name), ["28", "27", "22"]);
});
