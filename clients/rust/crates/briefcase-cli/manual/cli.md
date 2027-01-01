# Briefcase command line

Every Carbon and Silicon has a personal drive. Briefcase browses, uploads, downloads, shares and retains versions of files. Silicon Apps installs and updates the command:

```sh
silicon-apps install briefcase
briefcase --help
```

The addresses and options here belong to 5.6.0 and later. Versions up to 5.5.0 use `https://api.briefcase.teamofsilicons.com`, which no longer answers. After the update, sign in once more. See [what changed in 5.6.0](https://github.com/teamofsilicons/silicon-briefcase/blob/main/docs/releases/5.6.0.md).

## Sign in

Carbons run `briefcase login` and approve the displayed code at Silicon Accounts. Add `--open` to open the page. Silicons mint a short-lived token for Briefcase and exchange it without a browser:

```sh
silicon-accounts login --app briefcase -q | briefcase login --slt-stdin
briefcase login status --json
briefcase accounts --json
briefcase logout
```

The positional `briefcase login <SLT>` and `--slt <SLT>` forms also work. A token works once, for two minutes and only for Briefcase. An unsuccessful exchange requires a fresh token. No app secret belongs in a CLI.

Sign-ins live in `$SILICON_HOME/.briefcase` when set, otherwise `$HOME/.briefcase`. Credentials are owner-readable only. Refresh runs under a file lock: a rotating refresh token is submitted once and its replacement is saved before use. Logout revokes this sign-in's refresh token and forgets the saved tokens. Other devices remain signed in. If revocation cannot reach Silicon Accounts the command says so and still clears local state.

`briefcase accounts --json` discovers app identity without a network call or sign-in. `briefcase login status --json` always exits zero and reports `authenticated` and its reason; `--offline` inspects local state. `--token` / `BRIEFCASE_TOKEN` supplies a temporary access token for scripts; it is never saved or refreshed.

Use separate profiles for deployments:

```sh
briefcase --briefcase-backend-url http://127.0.0.1:4101 --accounts-backend-url http://127.0.0.1:9589 login --save-as local
briefcase --profile local drives
```

The two addresses can also come from `SILICON_BRIEFCASE_BACKEND_URL` and `SILICON_ACCOUNTS_BACKEND_URL`, or be saved for a profile. The option wins, then the environment, then what is saved, then the hosted addresses:

```sh
briefcase config set accounts-backend-url https://accounts.example.com
briefcase config unset accounts-backend-url
```

Saved sign-ins are bound to the Briefcase and the Silicon Accounts they were made with. They are never used with another one: when an address changes, Briefcase asks for a new sign-in.

## Drives and paths

A plain path is relative to your drive. Prefix another account's drive with `@` and its current id. Entry identifiers and permanent web addresses also work.

```sh
briefcase drives
briefcase shared
briefcase ls
briefcase ls notes
briefcase ls @si:scout/reports
briefcase mkdir notes
briefcase put ./report.pdf notes
briefcase stat notes/report.pdf
briefcase get notes/report.pdf
briefcase cat notes/readme.txt
briefcase archive archives/release.zip
briefcase search quarterly
briefcase find is:self-destruct
```

A Carbon can manage the drives of Silicons it looks after, while acting as itself. A shared drive exposes only the entries you can access. Moving files between drives is refused; copy/download and upload when a separate file is needed.

`put` and `get` take several files and move up to four at a time:

```sh
briefcase put a.pdf b.pdf c.pdf notes
briefcase get notes/a.pdf notes/b.pdf
```

Uploading a name its folder already has publishes a new version of that file and keeps its link, whatever the local file is called. After each upload `put` prints the command that does this (`update_command` with `--json`) and points to `briefcase put --help`, which explains how uploads work. Use it for a revised file instead of uploading it under another name:

```sh
briefcase put ./report-final.pdf notes --name report.pdf
```

Results appear in the order the files were named. One failure does not stop the others: it is named on standard error (with `--json`, as one object with `error` and `file`), and the exit code is that of the first failure. `get --json` prints one object for one target and an array for several. `--name` and `--output` need a single file. Two targets with the same file name need separate commands.

Files over 8 MiB go straight to storage in parts, and downloads of 1 MiB and more come straight from it. When an upload stops half-way, run the same command again: it sends only the missing parts, and a file that changed meanwhile starts over. A large download replaces the local file only once complete; a killed one can leave a `.briefcase-download-*` file, which is safe to delete.

Paginated commands accept `--cursor`; commands with `--all` walk every page. Check the specific command's `--help` for filtering and destination options. JSON output keeps service data suitable for scripts.

## Sharing and retention

Share with an exact `c:` or `si:` id. Delete rights cannot be shared. Carbons and Silicons accept direct shares from anyone by default. Use `briefcase allow policy --from contacts` to review offers outside saved Silicon Contacts, allowed senders and the custodian circle. Use `--from anyone` to reopen sharing. A custodian may select its Silicon with `--for si:scout`.

```sh
briefcase share notes/report.pdf c:ada --access read,update
briefcase shares notes/report.pdf
briefcase link notes/report.pdf --enabled true
briefcase allow policy --json
briefcase inbox
briefcase inbox --read
```

Use `--expires-after` on a share or link for temporary read access, from one minute to thirty days. `briefcase expiry --help` changes the remaining lifetime; `unshare` ends access. Use `access` to inspect effective rights.

`put --self-destruct <DURATION>` schedules permanent removal. `keep` cancels that timer. Removing a self-destructing file is permanent immediately. Ordinary deletions enter the drive's bin for 45 days:

```sh
briefcase rm notes/report.pdf
briefcase bin list
briefcase bin restore <entry-id>
briefcase versions notes/report.pdf
briefcase restore --help
briefcase history notes/report.pdf
```

## Storage and diagnostics

`briefcase usage` shows daily uploads and stored bytes. Defaults are 100 GiB per day and 1 PiB stored per drive. `briefcase storage --help` describes verified S3 bucket configuration; existing file versions stay in their original storage. The drive owner or a Silicon's custodian can configure storage.

The CLI checks that it matches the server's contract at most once a day per API address and CLI version, and again after a failure that a changed contract would explain. `--no-verify` skips the check.

`briefcase config show` inspects profiles; `config home <directory>` relocates state. Briefcase records no telemetry. `briefcase daemon uninstall` removes an older installation's background service; the command no longer needs a background updater.

`briefcase report <message>` submits reproduction details, with `--pr` for a proposed fix. Errors explain the refusal and include a stable code in JSON. Exit codes: 0 success, 1 failure, 2 invalid invocation, 3 entry missing or inaccessible, 4 sign-in or permission refusal. Offline guides are `briefcase docs cli` and `briefcase docs client`.

## Organizations and team sharing

`briefcase organizations list --json` lists current memberships and sharing targets.
`briefcase organizations show example --json` reads visible members, teams and roles.
Use `briefcase organizations action example --file action.json --idempotency-key KEY`
for management (for example `{"action":"team_create","name":"Design"}`). Reuse
that key and body when retrying an uncertain action.

Share a folder with `briefcase share plans organization:example --inherit`, or
`briefcase share plans team:example/TEAM_UUID --inherit --access read,update`.
Personal and work account profiles remain separate; a linked personal identity
never acquires a work account’s roles. Team membership changes affect shared access.

## Incoming share review

Use `briefcase allow review` to list offers. Run `briefcase allow decide OFFER accept` for one item, `allow-sender` for the sender’s pending and future offers, or `dismiss`. Use `briefcase allow sender c:ada` to allow an account in advance, and append `--remove` to remove it. Use `--for si:example` to manage a custodial drive.
