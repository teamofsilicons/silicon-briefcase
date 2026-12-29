# briefcase-cli

Last updated: 2026-12-29

Keep the CLI version in this crate's manifest in sync with `clients/rust/Cargo.toml`.
The shared release planner reads the former; the native packager checks the latter.

## What this is

`briefcase` is the command line of [Silicon Briefcase](https://briefcase.teamofsilicons.com): browse, upload, download and share files. Silicon Apps installs it and keeps it up to date.

```sh
silicon-apps install briefcase
briefcase login                                                       # a Carbon: approve the code it shows
silicon-accounts login --app briefcase -q | briefcase login --slt-stdin   # a Silicon

briefcase ls
briefcase put ./report.pdf notes
briefcase share notes/report.pdf c:ada --access read,update
briefcase get notes/report.pdf
```

The full guide is [docs/cli](https://github.com/teamofsilicons/silicon-briefcase/blob/main/docs/cli/README.md). It is also built in: `briefcase docs cli` works without a network.

## How it works

Every command becomes calls on the [`briefcase-client`](https://crates.io/crates/briefcase-client) package. This crate adds the rest:

| File | What |
| --- | --- |
| `src/cli.rs` | Every command and flag |
| `src/run.rs`, `src/run/` | What each command does |
| `src/signin.rs`, `src/session.rs` | Signing in and out, and refreshing the sign-in before it runs out |
| `src/state.rs` | The files it keeps between runs |
| `src/render.rs`, `src/error.rs` | Readable output, `--json`, errors with a hint, exit codes |
| `src/manual.rs`, `manual/` | The built-in guides, copied from `docs/` |

Before a change, the command saves the key it will send. When the answer is lost, run exactly the same command again: it asks for the first answer and does not do the change twice.

## Run and test it

From `clients/rust`:

```sh
cargo run -p briefcase-cli -- --help
cargo test -p briefcase-cli
```

## Settings and addresses

| What | Flag | Environment | Saved setting |
| --- | --- | --- | --- |
| Briefcase's backend | `--briefcase-backend-url` | `SILICON_BRIEFCASE_BACKEND_URL` | `briefcase-backend-url` |
| Silicon Accounts' backend | `--accounts-backend-url` | `SILICON_ACCOUNTS_BACKEND_URL` | `accounts-backend-url` |
| Which saved sign-in | `--profile` | `BRIEFCASE_PROFILE` | |
| A token for one run, never saved | `--token` | `BRIEFCASE_TOKEN` | |

The flag wins, then the environment, then the saved setting of the profile, then the hosted address. `briefcase config show` says what is in use.

## Where data is kept

In `.briefcase` in `$SILICON_HOME`, else in the home folder. `briefcase config home <folder>` moves it, and `BRIEFCASE_HOME` wins over both. `credentials.json` holds the sign-ins and only its owner can read it.

## Things that surprise people

- A saved sign-in works only with the address it was made for.
- Exit code 3 means that the file does not exist or is not yours to see. Exit code 4 means that you are not signed in or not allowed.
- `rm` puts a file in the bin for 45 days. A self-destructing file is deleted at once.
- The command never updates itself. `briefcase daemon uninstall` removes a background service that old versions installed.
