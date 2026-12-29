# Silicon Briefcase web

Last updated: 2026-12-29

In `pnpm dev`, sign in and open `/playground/files` to compare the file layouts.
The design playground is excluded from production builds.

An expired sign-in clears cached file previews. Recent searches and opened files stay
under the account's UUID until explicit sign-out.

Next.js 16 App Router, React 19, TypeScript, TanStack Query and Silicon UI (`@teamofsilicons/silicon-ui`, pinned to the version Silicon Accounts uses). The app uses the shared AppShell, Allo font and Silicon UI design tokens (see DESIGN.md). Node 24+, pnpm 10.33.0. Product configuration is in `lib/app.config.ts`; credentials are server-only.

## Run locally

### Use your own Silicon Account with the live service

For local development, set the following in the Git-ignored `.env.development.local` and add
`SESSION_SECRET` with a fresh value from `openssl rand -hex 48`. Leave `APP_SECRET`
unset for this configuration.

```dotenv
LOCAL_DEVICE_SIGN_IN=1
APP_ID=briefcase
SILICON_BRIEFCASE_URL=http://127.0.0.1:4100
SILICON_ACCOUNTS_BACKEND_URL=https://backend.accounts.teamofsilicons.com
SILICON_BRIEFCASE_BACKEND_URL=https://backend.briefcase.teamofsilicons.com
```

Run `pnpm install --frozen-lockfile` and `pnpm dev --hostname 127.0.0.1`. Open
[Briefcase sign-in](http://127.0.0.1:4100/auth/sign-in), choose **Open Silicon Accounts**, and
confirm that both tabs show the same code before approving. Keep the Briefcase tab open.
**This uses live data.** Uploads, deletions and sharing changes affect your actual account.

The server accepts this option only in development with a loopback public URL. It uses Briefcase's
public client ID for device authorization, refresh and revocation. Device sign-in must be enabled
for the app in Silicon Accounts. Remove the local device configuration before testing hosted sign-in.

### Run against a local Accounts stack

Copy `.env.example` to `.env.local` and fill the app secret and random session secret. Register `http://127.0.0.1:4100/auth/callback` (or the exact SILICON_BRIEFCASE_URL) for app `briefcase` in Accounts. Start the Briefcase API with a migrated PostgreSQL database and S3-compatible storage before running the web app.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://127.0.0.1:4100. Accounts owns email/phone/provider verification. The local E2E setup uses the Accounts stack's mock email sender; production needs a working delivery provider.

| Setting | Purpose |
| --- | --- |
| `APP_ID` | `briefcase` |
| `APP_SECRET` | Server-only `sa_app_…` for hosted sign-in |
| `LOCAL_DEVICE_SIGN_IN` | Set to `1` to opt into device sign-in on a local development server |
| `SILICON_ACCOUNTS_BACKEND_URL` | Silicon Accounts' backend; its sign-in page is read from its `/.well-known/openid-configuration`. Default `https://backend.accounts.teamofsilicons.com` |
| `SILICON_BRIEFCASE_BACKEND_URL` | Briefcase's service, the address alone, e.g. `http://127.0.0.1:4101`. Default `https://backend.briefcase.teamofsilicons.com` |
| `SESSION_SECRET` | At least 32 random bytes, e.g. `openssl rand -base64 48` |
| `SILICON_BRIEFCASE_URL` | Web origin; callback is `{SILICON_BRIEFCASE_URL}/auth/callback`. Default `https://briefcase.teamofsilicons.com` |
| `EXTRA_IMG_ORIGINS` | Optional comma-separated profile image origins |
| `EXTRA_ORIGINS` | Optional additional origins permitted to send state-changing requests |
| `TRANSFER_ORIGINS` | Optional comma-separated exact origins large files travel to and from (the storage bucket and its CDN); without it larger files go through the service |

Settings are read and validated at runtime. Non-loopback public production origins require HTTPS. Never use a `NEXT_PUBLIC_` variable for credentials. Keep `.env.local` outside Git and Docker build contexts.

## Sessions and files

Hosted PKCE sign-in exchanges the code on the server. Tokens live in an authenticated, encrypted httpOnly cookie; secure deployments use a `__Host-` prefix. Refresh uses shared durable state; see Durable browser sessions below.

`/api/*` checks same-origin mutations and forwards only allowlisted headers to the service with the sealed session's bearer. Bodies and responses stream; uploads keep an idempotency key across retries. The proxy timeout is 15 minutes. Public `/public-api/*` reaches only the anonymous file route and forwards no credentials. Range, Content-Length and Content-Disposition survive both routes. Uploaded document responses have a restrictive sandbox CSP. File reads keep the service's own private Cache-Control and ETag, so the browser reuses its copy after a 304.

The host of this site relays at most 4.5 MB per request, so a file over 4 MiB never goes through it: the page gets an upload ticket (`POST /v1/uploads/tickets`) and sends the file to the service itself. The ticket is the sign-in sealed for the service; no page can read it, and it starts uploads for five minutes only.

With `TRANSFER_ORIGINS` set, large files skip the service too: images, video, audio and downloads ask with `direct=true` and follow the service's redirect for files of 1 MiB and more, and files over 8 MiB are uploaded in parts straight to storage (`lib/client/upload.ts`). The bucket's CORS rules must allow `PUT` from SILICON_BRIEFCASE_URL.

File pages cover own/custodial drives, explicit shares, folder navigation, search, filters, list/grid views, uploads, folder creation, download, sharing, public links, activity, versions, rename/move, self-destruction, bin restore, notifications, usage and S3 setup. Preview readers are bounded: 256 KiB text, 10 MiB Office input and 12 MiB expanded XML. Office rendering is a text/table preview; originals preserve the complete formatting and media.

The frontend uses no file-content indexing service; search and authorization belong to Briefcase. Browser previews do not execute uploaded scripts or external document relationships.

## Verify

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm test:e2e
pnpm screens
```

Browser tests require real local Accounts (public9590/API9589/mock sender9592), Briefcase API4101 and storage. The share review test verifies file download after approval and automatic delivery from an allowed sender. It also requires a local Silicon Contacts API with the Briefcase share-check route, registered as `silicon-contacts` on the same Accounts stack. Set `BRIEFCASE_CONTACTS_URL` on the Briefcase API to its loopback origin. The tests start Next on4100 in `.next-e2e`, create fresh identities, and exercise uploaded bytes, sharing, public reads, session refresh/revocation, CSRF and accessibility. There is no stub file API. E2E state under `test-results/.auth` contains local secrets and is ignored. Screenshots go to `screens/` for visual review in four light/dark desktop/phone combinations.

`next build` produces `.next/standalone` by default. `Dockerfile.browser` copies that server, public files and static assets, runs unprivileged, and accepts runtime settings. For direct self-hosting, copy public and `.next/static` beside the standalone server before starting it. The nginx candidate routes streaming uploads through `/api/v1/uploads` without request buffering.

Briefcase 5.0 is deployed on the Accounts runtime. The [production release record](../deploy/RELEASE-organizations.md) distinguishes live API/browser checks from local organization-role tests and records the immutable service images and backups.

## Durable browser sessions

`lib/server/refresh-store.ts` and `refresh-state.ts` hold the current session and a random refresh operation key before
calling Accounts. A compare-and-set update prevents late responses from overwriting newer tokens or a saved sign-out.
Existing sealed cookies are adopted atomically. Cookies remain HttpOnly and encrypted; server state is encrypted with
`SESSION_SECRET`, with a separate purpose for each record. Keep that secret stable across deployments.

Production requires either `REFRESH_STATE_TABLE` plus `REFRESH_STATE_REGION` (DynamoDB, consistent reads and conditional
writes), or `REFRESH_STATE_PATH` on a durable, private local volume shared by all web processes on one host. Vercel
requires DynamoDB; `REFRESH_STATE_ROLE_ARN` selects an app-specific Vercel OIDC role with GetItem/PutItem permissions.
EC2 can use its instance role. Never share a development store with production. Development defaults to
`.dev/refresh-state.sqlite`; its parent directory and database are private. Configure DynamoDB TTL on `expires`.

Storage failures, transport failures, 5xx and recovery conflicts preserve the session and return a retryable error.
Recovered absolute access-token expiry is respected, including zero remaining lifetime: the successor is saved before
rotating again. Only a definitive `invalid_grant` ends the sign-in. Sign-out is saved before the cookie is cleared.
Tests in `tests/refresh-recovery.test.ts` cover competing refreshes, process restart, lost replies, expired recovery,
stale cookies, storage failure and sign-out racing a refresh. All replicas must use this protocol before traffic is
switched; do not roll back to the old token-refresh code once these sessions are in use.
