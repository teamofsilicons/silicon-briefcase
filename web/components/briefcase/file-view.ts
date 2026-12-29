"use client";

/** List or Grid, chosen for each page and each folder on its own. This browser remembers, for whoever uses it. */
import { useEffect, useState, useSyncExternalStore } from "react";

export type FileView = "list" | "grid";

const KEY = "briefcase-file-views";
/** Only the latest are kept, so this never grows without end. */
const MOST = 500;
const listeners = new Set<() => void>();
/** The places shown as a list, oldest first. Every other place is a grid. They are IDs, so no folder's name is kept here,
 *  and a renamed or moved folder keeps its view. */
let lists: string[] | undefined;

function read(): string[] {
  if (lists) return lists;
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    lists = Array.isArray(kept) ? kept.filter(place => typeof place === "string") : [];
  } catch { lists = []; }
  return lists;
}

function choose(place: string, view: FileView) {
  lists = [...read().filter(kept => kept !== place), ...(view === "list" ? [place] : [])].slice(-MOST);
  try { localStorage.setItem(KEY, JSON.stringify(lists)); } catch { /* It still holds until the page reloads. */ }
  listeners.forEach(changed => changed());
}

function subscribe(changed: () => void) {
  // Another tab chose.
  const stored = (event: StorageEvent) => { if (event.key === KEY || event.key === null) { lists = undefined; changed(); } };
  listeners.add(changed);
  window.addEventListener("storage", stored);
  return () => { listeners.delete(changed); window.removeEventListener("storage", stored); };
}

/** The view of one place, and how to change it. Without a place (a folder whose ID is still loading) the view is undefined,
 *  unless every place is a grid anyway. A choice made that early holds for the address, and is kept once the ID arrives.
 *  Drawn as a grid on the server, then set right before the files arrive. */
export function useFileView(place: string | undefined, address: string) {
  const [early, setEarly] = useState<{ address: string; view: FileView }>();
  const waiting = early?.address === address ? early.view : undefined;
  const kept = useSyncExternalStore(subscribe, () => place ? read().includes(place) ? "list" : "grid" : read().length ? undefined : "grid", () => "grid" as const);
  useEffect(() => { if (place && waiting) choose(place, waiting); }, [place, waiting]);
  return [waiting ?? kept, (view: FileView) => {
    setEarly(place ? undefined : { address, view });
    if (place) choose(place, view);
  }] as const;
}
