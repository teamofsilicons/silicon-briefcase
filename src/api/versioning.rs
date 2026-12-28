//! The wire contract this build serves, and how a client agrees to it.
//!
//! A client and a server disagree in two ways. They can disagree about the
//! whole surface — a client built for a later API talking to an older
//! deployment — and they can disagree about one operation, where a request or
//! response shape changed under a name that stayed the same. Both are settled
//! before the first real call: [`select`] negotiates the API major, and the
//! per-operation catalog below lets a client verify that every operation it
//! intends to call is the revision it was built against.
//!
//! An operation's version is bumped whenever its request, response, or behavior
//! changes in a way a client can observe. Adding an operation leaves every
//! other version alone.

use http::HeaderName;
use serde::Serialize;

/// Request header carrying the API majors a client supports, newest first.
pub const SUPPORTED_VERSIONS_HEADER: HeaderName =
    HeaderName::from_static("briefcase-supported-api-versions");
/// Response header naming the API major this response was served under.
pub const SELECTED_VERSION_HEADER: HeaderName = HeaderName::from_static("briefcase-api-version");

/// API majors this build serves, newest first.
pub const SUPPORTED_API_VERSIONS: [&str; 1] = ["v1"];

/// Version of the published contract document, matching `openapi.yaml`.
pub const CONTRACT_VERSION: &str = "5.5.0";

/// Service identity a client checks before trusting anything else it reads.
pub const SERVICE_NAME: &str = "silicon-briefcase";

/// One contracted operation and the revision of its request and response.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct OperationVersion {
    /// `operationId` from the published contract.
    pub id: &'static str,
    /// Revision of this operation's request and response shape.
    pub version: &'static str,
    /// HTTP method.
    pub method: &'static str,
    /// Path below the versioned API base.
    pub path: &'static str,
}

/// Every contracted operation, with the revision this build serves.
pub const OPERATIONS: [OperationVersion; 79] = [
    operation(
        "listAccountNotifications",
        "1.0.0",
        "GET",
        "/accounts/{account}/notifications",
    ),
    operation(
        "listSharedWithAccount",
        "1.0.0",
        "GET",
        "/accounts/{account}/shared",
    ),
    operation(
        "listAccountRecipients",
        "1.0.0",
        "GET",
        "/accounts/{account}/recipients",
    ),
    operation(
        "listShareReview",
        "1.0.0",
        "GET",
        "/accounts/{account}/share-review",
    ),
    operation(
        "decideShareReview",
        "1.0.0",
        "POST",
        "/accounts/{account}/share-review/{id}",
    ),
    operation(
        "allowReviewSender",
        "1.0.0",
        "PUT",
        "/accounts/{account}/share-review/senders/{sender}",
    ),
    operation(
        "removeReviewSender",
        "1.0.0",
        "DELETE",
        "/accounts/{account}/share-review/senders/{sender}",
    ),
    operation(
        "readIncomingShares",
        "1.0.0",
        "GET",
        "/accounts/{account}/incoming-shares",
    ),
    operation(
        "setIncomingShares",
        "1.1.0",
        "PUT",
        "/accounts/{account}/incoming-shares",
    ),
    operation("listRecipients", "1.0.0", "GET", "/recipients"),
    operation("resolveRecipient", "1.0.0", "GET", "/recipients/resolve"),
    operation("listContacts", "1.0.0", "GET", "/contacts"),
    operation("saveContact", "1.0.0", "POST", "/contacts"),
    operation("connectContacts", "1.0.0", "PUT", "/contacts/connection"),
    operation("readContactPhoto", "1.0.0", "GET", "/contacts/photos/{id}"),
    operation(
        "reserveDelegatedUpload",
        "3.0.0",
        "POST",
        "/obo/uploads/reserve",
    ),
    operation(
        "commitDelegatedUpload",
        "3.0.0",
        "POST",
        "/obo/uploads/commit",
    ),
    operation(
        "getDelegatedUploadStatus",
        "3.0.0",
        "POST",
        "/obo/uploads/status",
    ),
    operation(
        "cancelDelegatedUpload",
        "3.0.0",
        "POST",
        "/obo/uploads/cancel",
    ),
    operation(
        "transferDelegatedUpload",
        "2.1.0",
        "PUT",
        "/obo/uploads/{upload_id}/content",
    ),
    operation(
        "transferDelegatedUploadDirectly",
        "1.0.0",
        "POST",
        "/obo/uploads/{upload_id}/parts",
    ),
    operation("readApiVersion", "1.0.0", "GET", "/version"),
    operation("readAccountsInfo", "1.0.0", "GET", "/accounts"),
    operation("readAccount", "1.0.0", "GET", "/me"),
    operation("listOrganizations", "1.0.0", "GET", "/organizations"),
    operation("readOrganization", "1.0.0", "GET", "/organizations/{org}"),
    operation(
        "manageOrganization",
        "1.0.0",
        "POST",
        "/organizations/{org}/actions",
    ),
    operation("listDrives", "1.0.0", "GET", "/drives"),
    operation("listSharedWithMe", "1.1.0", "GET", "/shared"),
    operation(
        "listSiliconAllowedAccounts",
        "1.1.0",
        "GET",
        "/silicons/{silicon}/allowed-accounts",
    ),
    operation(
        "allowAccountToShareWithSilicon",
        "1.1.0",
        "PUT",
        "/silicons/{silicon}/allowed-accounts/{account}",
    ),
    operation(
        "disallowAccountToShareWithSilicon",
        "1.1.0",
        "DELETE",
        "/silicons/{silicon}/allowed-accounts/{account}",
    ),
    operation("listEntries", "2.0.0", "GET", "/entries"),
    operation("createFolder", "2.2.0", "POST", "/entries"),
    operation("getEntry", "1.0.0", "GET", "/entries/{entry_id}"),
    operation("updateEntry", "1.1.0", "PATCH", "/entries/{entry_id}"),
    operation("moveEntryToBin", "1.0.0", "DELETE", "/entries/{entry_id}"),
    operation(
        "readEntryContent",
        "1.0.0",
        "GET",
        "/entries/{entry_id}/content",
    ),
    operation(
        "downloadEntry",
        "1.0.0",
        "GET",
        "/entries/{entry_id}/download",
    ),
    operation(
        "resolvePermanentUrl",
        "2.0.0",
        "GET",
        "/paths/{owner}/{path}",
    ),
    operation("resolveDriveTop", "1.0.0", "GET", "/paths/{owner}"),
    operation(
        "resolveLegacyPermanentUrl",
        "1.0.0",
        "GET",
        "/org/{org_id}/{path}",
    ),
    operation(
        "listArchiveContents",
        "1.0.0",
        "GET",
        "/entries/{entry_id}/archive",
    ),
    operation("uploadFile", "1.1.0", "POST", "/uploads"),
    operation("uploadFileDirectly", "1.0.0", "POST", "/uploads/direct"),
    operation("createUploadTicket", "1.0.0", "POST", "/uploads/tickets"),
    operation("createFileOnBehalfOfMember", "3.0.0", "POST", "/obo/files"),
    operation(
        "createFolderOnBehalfOfMember",
        "3.0.0",
        "POST",
        "/obo/folders/create",
    ),
    operation(
        "listEntriesOnBehalfOfMember",
        "3.1.0",
        "POST",
        "/obo/entries/list",
    ),
    operation(
        "readFileOnBehalfOfMember",
        "3.0.0",
        "POST",
        "/obo/files/read",
    ),
    operation(
        "trashEntryOnBehalfOfMember",
        "3.1.0",
        "POST",
        "/obo/entries/trash",
    ),
    operation(
        "listPermissions",
        "1.0.0",
        "GET",
        "/entries/{entry_id}/permissions",
    ),
    operation(
        "grantPermission",
        "1.3.0",
        "POST",
        "/entries/{entry_id}/permissions",
    ),
    operation(
        "revokePermission",
        "1.1.0",
        "DELETE",
        "/entries/{entry_id}/permissions/{grant_id}",
    ),
    operation(
        "inspectEffectivePermissions",
        "1.1.0",
        "POST",
        "/permissions/effective",
    ),
    operation("searchFiles", "1.0.0", "GET", "/search"),
    // Retired: answers 410 and records nothing. Kept because 4.0 clients
    // verify it before their first call; remove with the next contract major.
    operation("submitReport", "1.0.0", "POST", "/reports"),
    operation("listNotifications", "1.1.0", "GET", "/notifications"),
    operation("readNotifications", "1.0.0", "POST", "/notifications/read"),
    operation(
        "listEntryActivity",
        "1.0.0",
        "GET",
        "/entries/{entry_id}/activity",
    ),
    operation(
        "listVersions",
        "1.0.0",
        "GET",
        "/entries/{entry_id}/versions",
    ),
    operation(
        "restoreVersion",
        "1.0.0",
        "POST",
        "/entries/{entry_id}/versions/{version_id}/restore",
    ),
    operation("readOrganizationUsage", "2.0.0", "GET", "/usage"),
    operation(
        "readEntryPreview",
        "1.0.0",
        "GET",
        "/entries/{entry_id}/preview",
    ),
    operation("readStorageUsage", "1.0.0", "GET", "/usage/storage"),
    operation("listBin", "1.1.0", "GET", "/bin"),
    operation("restoreEntry", "1.0.0", "POST", "/bin/{entry_id}/restore"),
    operation(
        "configureOrganizationBucket",
        "2.0.0",
        "PUT",
        "/storage/configuration",
    ),
    operation(
        "listInvitations",
        "2.1.0",
        "GET",
        "/entries/{entry_id}/invitations",
    ),
    operation(
        "createInvitation",
        "2.3.0",
        "POST",
        "/entries/{entry_id}/invitations",
    ),
    operation(
        "revokeInvitation",
        "1.1.0",
        "DELETE",
        "/entries/{entry_id}/invitations/{grant_id}",
    ),
    operation(
        "changeExpiringShare",
        "1.0.0",
        "PATCH",
        "/entries/{entry_id}/invitations/{grant_id}",
    ),
    operation(
        "makeEntryPermanent",
        "1.0.0",
        "DELETE",
        "/entries/{entry_id}/self-destruct",
    ),
    operation(
        "readLinkAccess",
        "1.1.0",
        "GET",
        "/entries/{entry_id}/link-access",
    ),
    operation(
        "setLinkAccess",
        "1.2.0",
        "PUT",
        "/entries/{entry_id}/link-access",
    ),
    operation("listEntryLogs", "2.0.0", "GET", "/entries/{entry_id}/logs"),
    operation("readPublicEntry", "2.0.0", "GET", "/public/{owner}/{path}"),
    operation(
        "inviteOnBehalfOfMember",
        "3.2.0",
        "POST",
        "/obo/invitations",
    ),
    operation(
        "setLinkAccessOnBehalfOfMember",
        "3.0.0",
        "POST",
        "/obo/link-access",
    ),
];

const fn operation(
    id: &'static str,
    version: &'static str,
    method: &'static str,
    path: &'static str,
) -> OperationVersion {
    OperationVersion {
        id,
        version,
        method,
        path,
    }
}

/// Chooses the newest API major both sides support.
///
/// A client advertises its majors newest-first in
/// [`SUPPORTED_VERSIONS_HEADER`]. The server walks its own list in the same
/// order and takes the first the client also named, so the outcome depends on
/// neither side's ordering being trusted. A client that advertises nothing is
/// answered with the newest major, which is what a browser or a curl session
/// asking for the version document wants.
///
/// Returns `None` when the client named majors and none of them is served,
/// which is a hard incompatibility rather than a request to guess.
#[must_use]
pub fn select(advertised: Option<&str>) -> Option<&'static str> {
    let Some(advertised) = advertised else {
        return SUPPORTED_API_VERSIONS.first().copied();
    };
    let requested: Vec<&str> = advertised
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .collect();
    if requested.is_empty() {
        return SUPPORTED_API_VERSIONS.first().copied();
    }
    SUPPORTED_API_VERSIONS
        .into_iter()
        .find(|served| requested.contains(served))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::{OPERATIONS, SUPPORTED_API_VERSIONS, select};

    #[test]
    fn every_operation_is_named_once_and_carries_a_revision() {
        let ids: BTreeSet<&str> = OPERATIONS.iter().map(|operation| operation.id).collect();
        assert_eq!(
            ids.len(),
            OPERATIONS.len(),
            "an operation id is listed twice"
        );
        for operation in OPERATIONS {
            assert_eq!(
                operation.version.split('.').count(),
                3,
                "{} must carry a three-part revision",
                operation.id
            );
            assert!(
                operation.path.starts_with('/'),
                "{} must name a path below the API base",
                operation.id
            );
        }
    }

    #[test]
    fn negotiation_takes_the_newest_shared_major_and_refuses_the_rest() {
        assert_eq!(select(None), Some("v1"));
        assert_eq!(select(Some("")), Some("v1"));
        assert_eq!(select(Some("v1")), Some("v1"));
        assert_eq!(select(Some("v2, v1")), Some("v1"));
        assert_eq!(select(Some(" v1 ")), Some("v1"));
        assert_eq!(select(Some("v2")), None);
        assert_eq!(select(Some("nonsense")), None);
    }

    #[test]
    fn the_served_majors_are_ordered_newest_first() {
        assert_eq!(SUPPORTED_API_VERSIONS, ["v1"]);
    }
}
