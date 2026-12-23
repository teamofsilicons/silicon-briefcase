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

export function driveContext(active: Drive | undefined, foreign: boolean, workAccount: boolean, org?: string) {
  if (active?.relation === "custodial") {
    const owner = active.owner;
    return {
      title: `${owner.display_name?.trim() || owner.id || "Silicon"}’s files`,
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
