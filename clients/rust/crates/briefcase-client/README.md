# Briefcase Rust client

Last updated: 2026-12-26

`briefcase-client` 5.6.0 is the official client for the Briefcase 5.5 contract, including incoming share settings. The caller owns persistence, session refresh and UI.

```toml
[dependencies]
briefcase-client = { version = "5.6.0", features = ["accounts"] }
```

```rust,no_run
use briefcase_client::{Client, Config, Destination, ListEntries, Upload};
# async fn example() -> briefcase_client::Result<()> {
let client = Client::connect(
    Config::new(briefcase_client::DEFAULT_API_URL)?
        .with_token(std::env::var("BRIEFCASE_TOKEN").unwrap_or_default()),
).await?;
let entries = client.list_entries(&ListEntries::default()).await?;
for entry in entries.items { println!("{}", entry.permanent_url); }
let file = client.upload(&Upload::file(Destination::path("notes"), "report.pdf")?).await?;
println!("{}", file.id);
# Ok(())
# }
```

`Client::connect` checks the service name, API major and all 75 operation identifiers, methods, paths and revisions it calls. `new_unchecked` is available when the caller already validated the pairing. API request execution does not install or update dependencies.

## How the code is laid out

| Path | What |
| --- | --- |
| `src/client.rs`, `src/config.rs`, `src/endpoints.rs` | The client, its time limits and the hosted addresses |
| `src/api/` | One method for each operation, by subject: `entries.rs`, `content.rs`, `sharing.rs`, `delegated.rs` and so on |
| `src/api/direct.rs` | Large files, straight to and from storage |
| `src/contract.rs` | The operations this version needs, checked against the server |
| `src/accounts.rs` | Signing in at Silicon Accounts (feature `accounts`) |
| `src/models.rs`, `src/requests.rs`, `src/error.rs` | What goes in and out, and errors |

It reads no settings and saves nothing. `src/endpoints.rs` has the hosted addresses. Test it from `clients/rust` with `cargo test -p briefcase-client --all-features`.

## Sign-in

Briefcase access tokens are issued by Silicon Accounts with audience `briefcase`. Enable the `accounts` feature to sign in as Briefcase's public client. `accounts::SignIn::start_device_sign_in` returns a verification code and URL for a Carbon. `finish_device_sign_in` polls while honoring the interval, pending state, slow-down, expiry and denial. Silicons use `exchange_short_lived_token` with a fresh token from `silicon-accounts login --app briefcase -q`.

The result carries the account, access token and rotating refresh token. Store tokens privately. Refresh single-flight and persist the entire replacement pair before using it. A reused refresh token ends the sign-in; do not blindly retry an uncertain refresh. Public clients use `client_id` without an app secret. Revoke refresh tokens at `/v1/oauth/revoke` when signing out.

## Drives and files

`drives()` lists the caller's drive and the drives of Silicons it looks after. `shared()` lists entries explicitly shared with it. Account uuids are permanent, case-sensitive text; display the account's current `c:` / `si:` id.

`Destination::path` names a path in the caller's drive. `Destination::in_drive("c:ada", "plans")` names another drive the caller can access. `entry_at` resolves a permanent owner address. Requests never claim another identity: a custodian always acts as itself.

The client supports entry listing and search, folder creation, streamed uploads and downloads, byte ranges, rename/move, permissions, invitations, expiring shares, public links, self-destruct cancellation, bin restore, versions, activity, archive listings, notifications, usage and verified S3 configuration. Paginated methods expose the service cursor. Hidden entries return the same not-found response as missing entries.

### How bytes travel

Briefcase authorizes every transfer. Large files then move straight to and from storage over short-lived links that carry no credential of yours; keep a link as private as the file. Nothing changes for the caller, and a drive or network that does not allow it goes through Briefcase instead.

- Reads (`read_content`, `download`, `read_content_at`, `download_at`, public links): from 1 MiB, the client follows the one link to storage itself. `download_at(owner, path)` needs a single request to Briefcase and also returns a folder as `tar.zst`. `write_to_file` and `download_to_file` fetch 32 MiB and more in four ranges and replace the destination only once complete. If the file changes meanwhile, they fail with `file_changed` and leave the destination alone. A process killed half-way can leave a `.briefcase-download-*` file beside the destination; it is safe to delete.
- `upload`: more than 8 MiB is hashed, then sent as parts, six at a time across all files of one client. Set `idempotency_key` and repeat the call after any failure: only the missing parts are sent. `upload_hashed` takes `FileHashes` you already have, so the file is read once less.
- Bytes always arrive as stored: a `.gz` file is never unpacked. Only JSON answers are compressed on the way.

## People and Contacts

`recipients()` returns the caller's invitation history and connected contacts. Rank candidates by `2 * invited + received`, then `last_invited_at`, then contact trust. `resolve_recipient()` resolves an exact account ID or UUID with permitted profile details and saved overrides. Use immutable UUIDs when sharing.

Use `incoming_shares(account)` to read the sender preference and `set_incoming_shares(account, false)` to restrict direct shares to saved contacts and the custodian circle. Pass `true` to accept shares from anyone.

After explicit user consent, `connect_contacts(true)` enables address-book access. `contacts()`, `save_contact(id, name, trust)` and `contact_photo(id)` use the caller's existing Briefcase credential; no Contacts credential belongs in the client. `save_contact` preserves the contact's other saved details. `connect_contacts(false)` disconnects without deleting contacts. `shared_with_filters(&SharedFilters { .. })` combines actual-sharer, saved/unsaved contacts, minimum trust and shared-file search before pagination.

## Acting from another app

Apps sign accounts in to themselves. To act at Briefcase, issue a Silicon Accounts User verification proof for receiving app `briefcase` and the operation's documented scope. Pass a `Proof` to the typed `delegated` methods. Briefcase validates the proof and the configured issuer allow-list, acts as its account, and records the issuing app.

Scopes include `briefcase.entries.list`, `briefcase.files.read`, `briefcase.files.write`, `briefcase.folders.create`, and the remaining operation catalogue in the API documentation. Each route requires its exact scope. Normal issuers stay inside `apps/<issuing-app>/` of the account's drive. Explicit first-party issuers can reach all entries the represented account can access. An app may trash only entries it created.

Delegated uploads reserve, stream bytes using the upload capability, then commit. The service resolves the drive from the reservation. Keep a stable operation id across safe retries and use the status/cancel operations after uncertainty.

`transfer_delegated_upload_directly` takes the same arguments as `transfer_delegated_upload` and sends more than 8 MiB straight to storage in parts. If its final answer is lost, it ends in a not-found error because the capability is spent: ask `delegated_upload_status`.

## Errors

`Error::code`, `hint`, `status`, `request_id` and `retry_after` retain actionable service diagnostics. `is_not_found` covers missing and inaccessible entries. Contract mismatches name the incompatible operation before file mutations begin. Credentials are redacted from debug output.

Briefcase records no telemetry; `Config::with_telemetry` and the `telemetry` module remain only as deprecated no-ops.

## Incoming share review

Use `share_review`, `decide_share` and `set_review_sender` to list and decide pending offers. A direct invitation or grant with `pending_review: true` conveys access once the recipient accepts it.
