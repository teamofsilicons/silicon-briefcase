"use client";

/** The last few searches that led somewhere, for each account in this browser. They go when the sign-in ends (kept-previews.ts). */
const KEY = "briefcase-recent-searches";
const MOST = 4;

function all(): Record<string, string[]> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return kept && typeof kept === "object" ? kept as Record<string, string[]> : {};
  } catch { return {}; }
}

export function recentSearches(account: string): string[] {
  const kept: unknown = all()[account];
  return Array.isArray(kept) ? kept.filter(search => typeof search === "string").slice(0, MOST) : [];
}

export function keepSearch(account: string, search: string) {
  const same = search.toLowerCase();
  try { localStorage.setItem(KEY, JSON.stringify({ ...all(), [account]: [search, ...recentSearches(account).filter(kept => kept.toLowerCase() !== same)].slice(0, MOST) })); } catch { /* Then there are none to show. */ }
}

export function forgetSearches() {
  try { localStorage.removeItem(KEY); } catch { /* Nothing was kept. */ }
}
