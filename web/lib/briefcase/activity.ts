/** What the service's action names (`entry.downloaded.v1`) mean, in words that follow a person's name. */
const WORDS: Record<string, string> = {
  content_read: "opened it", downloaded: "downloaded it", metadata_read: "looked at its details",
  file_created: "added it", folder_created: "created it", metadata_updated: "renamed or moved it",
  version_created: "saved a new version", version_restored: "restored an earlier version",
  link_access_changed: "changed link access", expiring_link_enabled: "turned on an expiring link", expiring_link_changed: "changed when the link expires",
  expiring_link_made_permanent: "made the link permanent", expiring_link_revoked: "turned off the link", expiring_link_expired: "link expired",
  self_destruct_set: "set it to delete itself", self_destruct_deleted: "deleted itself on time", made_permanent: "chose to keep it",
  subtree_deleted: "moved it to the bin", subtree_restored: "restored it from the bin",
};

export function activityWords(action: string | undefined) {
  const name = (action ?? "").replace(/^entry\./, "").replace(/\.v\d+$/, "");
  return WORDS[name] ?? (name ? name.replace(/[._]/g, " ") : "changed it");
}

/** The same with nobody named before it. */
export const activityTitle = (action: string | undefined) => activityWords(action).replace(/^./, letter => letter.toUpperCase());
