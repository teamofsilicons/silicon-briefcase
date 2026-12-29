# The Briefcase backend

Last updated: 2026-12-29

## What this is

The Rust code behind Silicon Briefcase. The website, the `briefcase` command, the Rust package and other apps call it over HTTP. The folder builds three programs:

| Program | What it does |
| --- | --- |
| `briefcase-api` | Answers HTTP |
| `briefcase-worker` | Work that can wait: invitation emails, previews, search text, deleting files whose time is up, and cleaning storage |
| `briefcase-migrate` | Applies the database migrations. A release runs it once, before the new version starts. |

## How it works

A request passes these places:

1. `api/mod.rs` lists every route and starts the server. `api/middleware.rs` maps `/v1` to `/api/v1` before routing, adds request ids and enforces time limits. `/health` returns `ok` and `/healthz` the same as JSON for published clients; `/readyz` checks database access.
2. `api/auth.rs` reads who is calling, and `infrastructure/accounts.rs` checks it. An access token from Silicon Accounts is checked against Accounts' public keys, and `TokenChecker` follows sign-outs. Sharing, storage configuration and deletion check live. Ordinary requests reuse a verified organization membership for up to 60 seconds. Another app that acts for an account sends a proof instead, and may use only the `/api/v1/obo/*` routes.
3. `api/drives.rs` decides in which drive the request acts, and with which rights: your own drive, the drive of a Silicon you look after, or a drive where something was shared with you.
4. A handler in `api/handlers/` calls a use case in `application/`. The rules that need no database are in `domain/`; `domain/permission.rs` has the rights.
5. `infrastructure/postgres/` reads and writes. PostgreSQL's own row security keeps each request inside one drive. Folder checks, cursor refills and the access history for the returned entries share a transaction.

**Files.** A small file passes through this program into storage. For a file over 8 MiB the website, the command and the Rust package ask for links instead, and send its parts straight to storage (`/api/v1/uploads/direct`). A reader who asks for it is sent straight to storage too, from 1 MiB on. Uploading the same name again makes a new version and keeps the old one.

**The worker** sends invitation emails from the outbox. Other file changes are recorded only in the audit log. It takes jobs from tables in the database, so nothing is lost when it stops. It never opens untrusted documents itself. A separate function without secrets does that: [`deploy/render`](../deploy/render/README.md).

Each published version queues its preview in the same transaction. PostgreSQL wakes the worker
for uploads, invitation emails and expiry changes. A separate listener uses one connection.
The worker checks deadlines at startup, after reconnecting and at least once a minute.
It compares the full search, preview and storage tables hourly.

Apps can set `self_destruct_minutes` when [reserving a new upload](../docs/obo.md). The timer starts at commit.

Accounts tells Briefcase about changed names, photos and ended accounts at `POST /webhook/` (`api/handlers/accounts.rs`).

Every route is in [openapi.yaml](../openapi.yaml), and in words in [docs/api](../docs/api/README.md).

## Run and test it

From the repository root, with Docker for PostgreSQL and storage:

```sh
cp .env.example .env                 # then fill in the Silicon Accounts values
set -a; . ./.env; set +a             # the programs read the environment, not the file
docker compose up -d
cargo run --bin briefcase-migrate
cargo run --bin briefcase-api        # http://127.0.0.1:4101
cargo run --bin briefcase-worker
```

```sh
cargo fmt --all --check
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo test --locked --all-targets --all-features -- --test-threads=1
```

Tests that need a database run only when `BRIEFCASE_TEST_DATABASE_URL` is set. Those that need storage want `BRIEFCASE_TEST_S3_BUCKET` and `BRIEFCASE_S3_ENDPOINT_URL`.

## Settings and addresses

`config.rs` and `config/` read and check every setting when a program starts. [.env.example](../.env.example) has each one with a comment. `config/endpoints.rs` has every address and its default. Each can be changed without a new build:

| Setting | What it is |
| --- | --- |
| `SILICON_BRIEFCASE_BACKEND_URL` | This API's own address |
| `SILICON_BRIEFCASE_URL` | The website. Share links and permanent file addresses start with it. |
| `SILICON_ACCOUNTS_BACKEND_URL` | Silicon Accounts |
| `SILICON_ORGANIZATIONS_BACKEND_URL`, `SILICON_CONTACTS_BACKEND_URL` | Silicon Organizations and Silicon Contacts |
| `BRIEFCASE_FILES_URL` | The address in front of storage that large downloads use |

## Where data is kept

Names, rights, versions and jobs are in PostgreSQL, in the schema `briefcase`. The tables come from [`migrations/`](../migrations). The bytes of files are in S3 storage, under keys that say nothing about their names. A drive's owner can choose their own bucket. Older versions then stay where they were.

## Things that surprise people

- A file you may not see and a file that does not exist give the same 404.
- The API and the worker use different database roles. The worker may see every drive; the API's role must not.
- An ordinary deletion stays in the bin for 45 days. A self-destructing file never goes to the bin.
- Moving a file from one drive to another is refused. Download it and upload it again.
- An operation has its own version in `api/versioning.rs`. Raise it whenever its request or answer changes.
