import type { Account, Entry, SharedItem } from "./types";

export type FilePerson = { account: Account; role: "Drive owner" | "Drive owner and sender" | "Sender" };

/** The shared listing identifies the drive separately from the entry owner and grant senders. */
export function sharedPeople({ owner, shared_by = [] }: Pick<SharedItem, "owner" | "shared_by">): FilePerson[] {
  const senders = new Map(shared_by.map(person => [person.uuid, person]));
  const ownerShared = senders.delete(owner.uuid);
  return [
    { account: owner, role: ownerShared ? "Drive owner and sender" : "Drive owner" },
    ...Array.from(senders.values(), account => ({ account, role: "Sender" as const })),
  ];
}

/** Describe only the capabilities reported for this viewer. A folder's write right lets them add children. */
export function viewerAccess(entry: Pick<Entry, "effective_access" | "type" | "visibility">) {
  if (entry.visibility === "traversal") return "Shared items only";
  const access = entry.effective_access;
  const actions = [
    access.includes("read") && "View and download",
    entry.type === "folder" && access.includes("write") && "Add files",
    access.includes("update") && "Edit",
    access.includes("delete") && "Delete",
    access.includes("manage_permissions") && "Manage access",
  ];
  return actions.filter(Boolean).join(" · ") || "No access";
}
