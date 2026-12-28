# Delegated uploads

Briefcase 4 uses Accounts User verification proofs for reserve, commit, status and cancel, and a narrow upload capability only for bytes. The full workflow and scopes are in [Apps acting for an account](../obo.md). The [OpenAPI schemas](../../openapi.yaml) describe the exact typed manifests and responses.

Persist the logical operation id and manifest through retries. Hash the source before reserve. Match its length and SHA-256 during transfer. A reservation is not publication: only commit makes content visible. An expired, cancelled or already published reservation must be reconciled by its status, not blindly restarted. Storage cleanup runs in the worker.

Large files should skip the relay: `POST /obo/uploads/{upload_id}/parts` takes the same capability and the SHA-256 of every part, and answers `202` with a link for each part storage does not hold yet. Send every part to its link, from a server or straight from the sender's own device, and repeat the call: `200` means the bytes are staged and ready to commit. The links carry their own permission, so a page or phone app can use them without ever seeing the capability. A drive kept in its owner's own bucket answers `409 direct_upload_unavailable`; the plain transfer route stays open for it.

 Existing IAM reservations must be drained before cutover because their authority bindings differ.
