import { plainWords } from "@/lib/plain";
export type Account = { uuid: string; id: string | null; kind: "carbon" | "silicon"; display_name?: string | null; pfp_url?: string | null };
export type Drive = { owner: Account; relation: "own" | "custodial"; root_id: string; storage_external_id?: string; permanent_url: string };
export type Entry = {
  id: string; org_id: string; name: string; path: string; parent_id: string | null; type: "file" | "folder";
  size: number | null; content_type: string | null; render: string | null; visibility: string;
  updated_at: string | null; created_at: string | null; deleted_at: string | null; self_destruct_at: string | null;
  owner: { type: string; id: string } | null; origin_app_id: string | null; effective_access: string[];
  permanent_url: string;
  /** Whether the service has a small picture of the file: `ready`, `pending` while it makes one, null when it never will. */
  picture?: "ready" | "pending" | null;
};
export type EntryPage = { items: Entry[]; next_cursor: string | null };
export type SharedItem = { entry: Entry; owner: Account; shared_by?: Account[]; shared_at?: string };
export type SharedPage = { items: SharedItem[]; next_cursor: string | null };
export type Grant = { pending_review?: boolean; id: string; principal: { type: string; id: string; public_id?: string; name?: string }; access: string[]; inherit: boolean; expires_at: string | null };
export type LinkAccess = { enabled: boolean; effective: boolean; can_manage: boolean; inherited_from: string | null; expires_at: string | null; url: string | null };
export type Version = { id: string; size: number; content_type: string; created_at: string; created_by?: { id: string } };
export type Activity = { id: string; action?: string; event?: string; kind?: string; actor?: { id: string }; occurred_at: string };
export type Usage = { storage: { used_bytes: number; limit_bytes: number }; daily_uploads: { used_bytes: number; limit_bytes: number; resets_at: string } };
export type Notification = { id: string; kind: string; read: boolean; actor: { type?: "carbon" | "silicon" | "application"; id: string } | null; subject: { entry_id: string; type?: "file" | "folder"; name: string; permanent_url: string } | null; created_at: string };
/** Everyday units, counted in 1,024s like the limits themselves, so 15 GB reads as 15 GB. */
export const size = (bytes: number | null | undefined) => {
  if (bytes == null) return "—";
  const n = bytes ? Math.min(5, Math.floor(Math.log(bytes) / Math.log(1024))) : 0;
  return `${(bytes / 1024 ** n).toLocaleString(undefined, { maximumFractionDigits: n ? 1 : 0 })} ${["B", "KB", "MB", "GB", "TB", "PB"][n]}`;
};
export const date = (value: string | null | undefined) => value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
export const entryUrl = (id: string, suffix = "") => `/v1/entries/${encodeURIComponent(id)}${suffix}`;
export const contentUrl = (id: string, download = false) => `/api${entryUrl(id, download ? "/download" : "/content")}`;
/** With `direct`, a file of 1 MiB or more is answered with a redirect to storage. Not for fetch() or a PDF frame. */
export const directUrl = (url: string, direct: boolean) => direct ? `${url}${url.includes("?") ? "&" : "?"}direct=true` : url;
export const previewUrl = (id: string) => `/api${entryUrl(id, "/preview")}`;
/** What to tell people about a failure. */
export const message = plainWords;

export function accessLabel(access: string[]) {
  if (access.includes("write") && access.includes("update")) return "Can view, add, and edit";
  if (access.includes("update")) return "Can view and edit";
  if (access.includes("write")) return "Can view and add files";
  return "Can view and download";
}
/** A connected app's public name and logo (app/api/apps). */
export type AppInfo = { id: string; name: string; logo_url: string | null };
