/**
 * What people read when something fails: short everyday words for what happened and what to do. The services' own messages are
 * written for whoever calls them (`ApiError.message`), so what is known by its code or status is said here instead. A
 * service's specific message with no words here is still shown: it says more than a general one would.
 */
import type { ApiErrorInit } from "./errors";
import { durationText, readableTimes } from "./format";

const DOWN = "Briefcase isn’t working right now. Please try again in a minute.";
const OFFLINE = "We can’t reach Briefcase. Check your internet and try again.";
const CHANGED = "Something changed in the meantime. Refresh the page and try again.";
const UNSURE = "Something went wrong. Please try again.";
const NO_PREVIEW = "We can’t show what’s inside. Download it to open it.";

const BY_CODE: Record<string, string> = {
  network_error: OFFLINE,
  aborted: "This was cancelled.",
  cross_site_request: "Refresh the page and try again.",
  commit_outcome_unknown: "We’re not sure this worked. Refresh the page to check.",
  daily_upload_limit_exhausted: "You’ve reached today’s upload limit.",
  storage_limit_exhausted: "There’s no space left.",
  // Files and folders
  entry_name_exists: "Something here already has that name. Choose another name.",
  invalid_name: "That name can’t be used. Choose another name.",
  reserved_name: "That name is taken by Briefcase. Choose another name.",
  cross_drive_move: "You can only move this inside the same Briefcase. To put it in another one, download it and upload it there.",
  invalid_search: "We can’t search for that. Try different words.",
  invalid_filter: "We can’t search for that. Try different words.",
  archive_encrypted: "This needs a password. Download it to open it.",
  archive_too_large_to_list: NO_PREVIEW,
  archive_unreadable: NO_PREVIEW,
  not_an_archive: NO_PREVIEW,
  // People and sharing
  unknown_account: "We can’t find that account. Check the ID.",
  invalid_account_id: "That ID doesn’t look right. It should be like c:ada or si:scout.",
  account_inactive: "You can’t share with that account right now.",
  account_deleted: "That account was deleted.",
  protected_folder: "This folder can’t be shared with a link.",
  incoming_shares_restricted: "This Silicon only accepts files from its contacts.",
  group_not_available: "Choose a team or organization you’re in.",
  contacts_not_connected: "Connect your contacts first.",
  contacts_unavailable: "We can’t open your contacts right now. Please try again in a minute.",
  contacts_access_denied: "We can’t open your contacts. Connect them again.",
  contacts_too_many: "You have too many contacts to show here. Open Silicon Contacts to see them.",
  contact_invalid: "Add a name, and a trust level from 1 to 255.",
  contact_self: "You can’t add yourself.",
  organizations_unavailable: "We can’t open your organizations right now. Please try again in a minute.",
};

const BY_STATUS: Record<number, string> = {
  400: UNSURE,
  401: "You’re signed out. Please sign in again.",
  403: "You don’t have permission to do this.",
  404: "We can’t find this. It may be deleted, or not shared with you.",
  409: CHANGED,
  410: "This is gone.",
  413: "This is too big.",
  422: "Something you entered isn’t right. Check it and try again.",
  429: "That was too many tries.",
};

/** What the service says when it has nothing specific to say (src/error.rs). */
const GENERAL = new Set([
  "The request could not be interpreted.",
  "The request contains invalid data.",
  "The actor is not authorized for this action.",
  "The requested resource was not found.",
  "The request conflicts with the current resource state.",
  "The HTTP request was rejected.",
]);

type Failure = Pick<ApiErrorInit, "status" | "message"> & Partial<ApiErrorInit>;

export function plainWords(error: unknown): string {
  if (!error || typeof error !== "object") return UNSURE;
  const { status, code, message, hint, retryAfter, cause } = error as Partial<Failure>;
  if (typeof status !== "number") {
    // An Error this app threw says its own words; the browser's (TypeError, SyntaxError…) are for developers.
    return error instanceof Error && error.name === "Error" && error.message ? error.message : UNSURE;
  }
  if (code === "client_error") return cause instanceof Error ? plainWords(cause) : UNSURE;
  const general = code === "unexpected_response" || !message || GENERAL.has(message);
  const known = (code && BY_CODE[code]) || (status === 401 || status === 413 || status === 429 || general ? BY_STATUS[status] : undefined);
  const words = known ?? (status >= 500 ? DOWN : status === 0 || general ? UNSURE : readableTimes([message, hint].filter(Boolean).join(" ")));
  const wait = status === 429 ? (retryAfter ? ` Try again in ${durationText(retryAfter)}.` : " Please try again later.") : "";
  return words + wait;
}
