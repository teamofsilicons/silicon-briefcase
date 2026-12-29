import type { Drive, Entry } from "./types";

const names = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Group all loaded pages together without reordering the query cache or ranked search results. */
export function directoryGroups<T extends Pick<Entry, "type" | "name">>(entries: T[]) {
  const files: T[] = [];
  const folders: T[] = [];
  for (const entry of entries) {
    (entry.type === "folder" ? folders : files).push(entry);
  }
  const byName = (a: T, b: T) => names.compare(a.name, b.name);
  return { folders: folders.sort(byName), files: files.sort(byName) };
}

/** An external drive can be managed or shared. Wait for the drive list to tell which. */
export function resolveDrive(drives: Drive[] | undefined, drive: string, uuid: string, id?: string | null) {
  const active = drives?.find(item => drive
    ? item.owner.uuid === drive || item.owner.id === drive
    : item.relation === "own");
  if (active?.relation === "custodial") return { active, section: "/silicons" };
  if (active || !drive || drive === uuid || drive === id) return { active, section: "/files" };
  return { active, section: drives ? "/shared" : null };
}

export const siliconName = (drive: Drive) => drive.owner.display_name?.trim() || drive.owner.id || "Silicon";
/** Its ID, for under its name. Nothing when it has no name, since the ID is then shown as the name. */
export const siliconLine = (drive: Drive) => drive.owner.id && drive.owner.id !== siliconName(drive) ? drive.owner.id : undefined;

export function driveContext(active: Drive | undefined, foreign: boolean, workAccount: boolean, org?: string) {
  if (active?.relation === "custodial") {
    const owner = active.owner;
    return {
      title: `${siliconName(active)}’s files`,
      label: "Managed drive",
      account: owner.id || owner.uuid,
    };
  }
  if (!active && foreign) return { title: "Shared with me", label: "Shared folder", account: null };
  return {
    title: "My files",
    label: workAccount ? org || "Work drive" : "Personal drive",
    account: active?.owner.id,
  };
}

/** Never substitute the root if a folder is still loading or the viewer lacks add access. */
export function creationParent(active: Drive | undefined, folder: string, current?: Pick<Entry, "id" | "effective_access">) {
  if (!folder) return active?.root_id;
  return current?.effective_access.includes("write") ? current.id : undefined;
}

/** Briefcase makes `apps` at the top of a drive, and one folder in it for each app that keeps files there. Both names are
 *  reserved, and nobody can rename, move, share or delete either folder. What is inside an app's folder is ordinary. */
export function systemFolder(entry: Pick<Entry, "type" | "path">): "apps" | "app" | null {
  const parts = entry.path.split("/").filter(Boolean);
  if (entry.type !== "folder" || parts[0] !== "apps" || parts.length > 2) return null;
  return parts.length === 1 ? "apps" : "app";
}
/** The ID of the app whose folder a path is in. */
export const appIn = (path: string) => path.match(/^apps\/([^/]+)/)?.[1] ?? null;
/** A path in words, folder by folder, with the names of the folders Briefcase keeps for apps. */
export const placeNames = (path: string, appName: (id: string) => string = id => id) => path.split("/").filter(Boolean)
  .map((part, index, parts) => parts[0] !== "apps" || index > 1 ? part : index ? appName(part) : "Apps");

const parentPath = (path: string) => path.split("/").slice(0, -1).join("/");

/** Where a found file or folder is, in words: its folder in your drive, a managed drive, or something shared with you. */
export function fileLocation(entry: Pick<Entry, "org_id" | "path">, drives: Drive[] | undefined) {
  const drive = drives?.find(item => item.owner.uuid === entry.org_id);
  const name = drive ? driveContext(drive, false, false).title : drives ? "Shared with me" : "";
  return [name, parentPath(entry.path).replace(/^apps(?=\/|$)/, "Apps")].filter(Boolean).join(" / ");
}

/** Opens a folder, or a file's details beside the folder that holds it. Its folder may be closed to you in a shared drive. */
export function fileHref(entry: Pick<Entry, "id" | "type" | "org_id" | "path">, drives: Drive[] | undefined) {
  const drive = drives?.find(item => item.owner.uuid === entry.org_id);
  const query = new URLSearchParams();
  const path = entry.type === "folder" ? entry.path : drive ? parentPath(entry.path) : "";
  if (path) query.set("path", path);
  if (drive?.relation !== "own") query.set("drive", entry.org_id);
  if (entry.type !== "folder") query.set("entry", entry.id);
  return `/files?${query}`;
}

/** Opens the folder an entry is in, or its drive when it is in none. */
export function folderHref(entry: Pick<Entry, "id" | "org_id" | "path">, drives: Drive[] | undefined) {
  return fileHref({ ...entry, type: "folder", path: parentPath(entry.path) }, drives).replace(/\?$/, "");
}

/** A Silicon has its own Briefcase, with every page yours has, for the person who looks after it: the same addresses with
 *  `?drive=`. Only My Silicons is missing, because Silicons do not look after others. */
export const SILICON_PAGES = ["/files", "/shared", "/recent", "/contacts", "/organizations", "/bin", "/settings"];

/** A page in the open Silicon's Briefcase, where it has that page; otherwise the page in your own. */
export function briefcaseHref(href: string, silicon?: Drive) {
  return silicon && SILICON_PAGES.includes(href) ? `${href}?drive=${encodeURIComponent(silicon.owner.uuid)}` : href;
}

/** The Silicon whose Briefcase an address opens. A folder shared from someone else's drive is still your Briefcase. */
export function openSilicon(drives: Drive[] | undefined, pathname: string, drive: string | null) {
  return drive && SILICON_PAGES.includes(pathname) ? pageSilicon(drives, drive) : undefined;
}

/** The Silicon a page is for, when `?drive=` names one you look after. */
export function pageSilicon(drives: Drive[] | undefined, drive?: string) {
  return drive ? drives?.find(item => item.relation === "custodial" && (item.owner.uuid === drive || item.owner.id === drive)) : undefined;
}

/** The drive a page about one drive is for: the one it names, or your own. */
export function pageDrive(drives: Drive[], drive?: string) {
  return drives.find(item => item.owner.uuid === drive || item.owner.id === drive) ?? drives.find(item => item.relation === "own") ?? drives[0];
}
