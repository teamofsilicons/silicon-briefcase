/**
 * Where Silicon Accounts' own pages are: the hosted sign-in, and the site where a Carbon manages their account. They are
 * known for the Silicon Accounts of Team of Silicons. Any other one says so itself, in
 * {SILICON_ACCOUNTS_BACKEND_URL}/.well-known/openid-configuration, so that address is all its Briefcase needs.
 */
import { ACCOUNTS_BACKEND_URL, ACCOUNTS_URL } from "../endpoints";
import { serverEnv } from "./env";

export interface AccountsPages {
  /** The account site's origin. */
  origin: string;
  /** The hosted sign-in. */
  authorize: string;
}

const HOSTED: AccountsPages = { origin: ACCOUNTS_URL, authorize: `${ACCOUNTS_URL}/authorize` };
const TIMEOUT_MS = 5_000;
/** How long a failed answer stands before the next request asks again. */
const RETRY_AFTER_MS = 10_000;

let known: { backend: string; until: number; pages: Promise<AccountsPages> } | null = null;

async function discover(backend: string): Promise<AccountsPages> {
  const document = `${backend}/.well-known/openid-configuration`;
  const response = await fetch(document, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${document} answered HTTP ${response.status}.`);
  const { authorization_endpoint: endpoint } = (await response.json()) as { authorization_endpoint?: unknown };
  const page = new URL(String(endpoint));
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(page.hostname);
  if (page.protocol !== "https:" && !(page.protocol === "http:" && local)) throw new Error(`${document} names a sign-in page that is not https.`);
  return { origin: page.origin, authorize: page.href };
}

/** Rejects when another Silicon Accounts cannot be asked where its pages are. */
export function accountsPages(): Promise<AccountsPages> {
  const backend = serverEnv().accountsBackendUrl;
  if (backend === ACCOUNTS_BACKEND_URL) return Promise.resolve(HOSTED);
  if (known?.backend === backend && known.until > Date.now()) return known.pages;
  const entry = { backend, until: Infinity, pages: discover(backend) };
  entry.pages.catch(() => { entry.until = Date.now() + RETRY_AFTER_MS; });
  known = entry;
  return entry.pages;
}
