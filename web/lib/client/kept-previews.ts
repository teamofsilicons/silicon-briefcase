"use client";

/** Small copies of your own files, kept in this browser so that a reload does not read the files again. They are cleared
 *  when the sign-in ends (session.ts, the sign-in page, and `tidy` for one that ended while nobody was looking). A browser that stores nothing just reads the files again. */
import { useEffect } from "react";
import { forgetAllOpened } from "./opened-files";
import { forgetSearches } from "./recent-searches";

const NAME = "briefcase-previews", STORE = "previews";
const DAY = 86_400_000;
/** About 25 MB of pictures; the ones not looked at for longest go first. */
const MOST = 500, LONGEST = 30 * DAY;

type Kept = { key: string; version: string; value: unknown; used: number };

let opened: Promise<IDBDatabase> | undefined;
function open() {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "key" }).createIndex("used", "used");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  // A failed start may work the next time.
  opened.catch(() => { opened = undefined; });
  return opened;
}

/** Runs one transaction, and answers once it is saved. */
async function inStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void) {
  const database = await open();
  return new Promise<T | undefined>((resolve, reject) => {
    const transaction = database.transaction(STORE, mode);
    const request = work(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onabort = transaction.onerror = () => reject(transaction.error);
  });
}

/** Storage may be off, full or stuck. None of that may hold up a preview or a sign-out. */
const orNothing = <T,>(work: Promise<T>) => Promise.race([work.catch(() => undefined), new Promise<undefined>(resolve => setTimeout(resolve, 1000))]);

const keyOf = (account: string, id: string) => `${account}/${id}`;

/** The copy kept of this version of a file. `null` inside is a file with nothing to show. */
export async function keptPreview<T>(account: string, id: string, version: string): Promise<{ value: T } | undefined> {
  void tidy(account);
  const kept = await orNothing(inStore<Kept | undefined>("readonly", store => store.get(keyOf(account, id))));
  if (!kept || kept.version !== version) return undefined;
  if (Date.now() - kept.used > DAY) void orNothing(inStore("readwrite", store => { store.put({ ...kept, used: Date.now() }); }));
  return { value: kept.value as T };
}

/** Set when the sign-in ends, so that a file still being read then is not kept. */
let ended = false;

/** Keeps a copy in place of the file's last version. */
export function keepPreview(account: string, id: string, version: string, value: unknown) {
  if (ended) return;
  void orNothing(inStore("readwrite", store => { store.put({ key: keyOf(account, id), version, value, used: Date.now() } satisfies Kept); }));
}

let tidied = false;
/** Once a page load: drops the copies nobody has looked at lately, and those of accounts no longer signed in here. */
async function tidy(account: string) {
  if (tidied) return;
  tidied = true;
  const keys = await orNothing(inStore("readonly", store => store.getAllKeys())) ?? [];
  const strangers = new Set(keys.map(key => String(key).split("/")[0]).filter(owner => owner !== account));
  if (strangers.size > 0) {
    const answer = await fetch("/auth/accounts", { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } }).catch(() => null);
    // Without an answer, nobody is taken for signed out.
    const accounts = answer?.ok ? (await answer.json().catch(() => null) as { accounts?: { uuid: string }[] } | null)?.accounts : undefined;
    if (accounts) for (const { uuid } of accounts) strangers.delete(uuid); else strangers.clear();
  }
  let extra = keys.length - MOST;
  await orNothing(inStore("readwrite", store => {
    const oldest = store.index("used").openCursor();
    oldest.onsuccess = () => {
      const cursor = oldest.result;
      if (!cursor) return;
      const { key, used } = cursor.value as Kept;
      if (extra > 0 || used < Date.now() - LONGEST || strangers.has(key.split("/")[0])) { extra--; cursor.delete(); }
      cursor.continue();
    };
  }));
}

export function forgetPreviews(explicitSignOut = false) {
  ended = true;
  if (explicitSignOut) {
    forgetSearches();
    forgetAllOpened();
  }
  return orNothing(inStore("readwrite", store => { store.clear(); }));
}

/** Expiry clears cached file content, but preserves each account's local history. */
export function ForgetPreviews({ signedOut = false }: { signedOut?: boolean }) {
  useEffect(() => { void forgetPreviews(signedOut); }, [signedOut]);
  return null;
}
