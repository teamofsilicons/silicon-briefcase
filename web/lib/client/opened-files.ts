"use client";

/** The files and folders each account opened in this browser, so the search can offer them at once and put the ones opened
 *  most and latest first. They go when the sign-in ends (kept-previews.ts). */
import type { FoundEntry } from "@/lib/briefcase/search";

const KEY = "briefcase-opened";
const MOST = 100;
const MINUTE = 60_000;
/** An open counts for half as much two weeks later. */
const HALF = 14 * 24 * 60 * MINUTE;

export type Opened = { entry: FoundEntry; score: number; at: number };

function all(): Record<string, Opened[]> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return kept && typeof kept === "object" ? kept as Record<string, Opened[]> : {};
  } catch { return {}; }
}

function save(account: string, opened: Opened[]) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...all(), [account]: opened.slice(0, MOST) })); } catch { /* Then there are none to offer. */ }
}

/** Latest first, each with what its opens are worth now. */
export function openedFiles(account: string): Opened[] {
  const kept: unknown = all()[account], now = Date.now();
  return Array.isArray(kept) ? (kept as Opened[]).filter(item => item?.entry?.id && item.entry.name && item.entry.path)
    .map(item => ({ ...item, score: item.score * 0.5 ** ((now - item.at) / HALF) })) : [];
}

export function keepOpened(account: string, { id, name, path, type, org_id, content_type }: FoundEntry) {
  const opened = openedFiles(account), before = opened.find(item => item.entry.id === id), now = Date.now();
  // Its new name or place is kept, but looking at one file for a while is one open.
  const again = !!before && now - before.at < MINUTE;
  save(account, [{ entry: { id, name, path, type, org_id, content_type }, score: (before?.score ?? 0) + (again ? 0 : 1), at: now }, ...opened.filter(item => item !== before)]);
}

/** Something deleted, or no longer there for you. */
export function forgetOpened(account: string, id: string) {
  const opened = openedFiles(account);
  if (opened.some(item => item.entry.id === id)) save(account, opened.filter(item => item.entry.id !== id));
}

export function forgetAllOpened() {
  try { localStorage.removeItem(KEY); } catch { /* Nothing was kept. */ }
}
