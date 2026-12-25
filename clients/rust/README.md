# Briefcase for Rust and the command line

Last updated: 2026-12-26

## What this is

A Rust workspace of its own, apart from the backend, with two parts:

| Folder | What |
| --- | --- |
| [`crates/briefcase-client`](crates/briefcase-client/README.md) | The Rust package. Programs use it to work with files. |
| [`crates/briefcase-cli`](crates/briefcase-cli/README.md) | The `briefcase` command. It makes every call through the package. |

Both have the same version and speak the same contract as the backend.

## How it works

The package knows the API and keeps nothing. The command adds what a person or a Silicon needs around it: a saved sign-in, readable output and safe repeats. Before the first call, the package asks the server which operations it has, and stops with a clear message when they do not fit together.

## Run and test it

From this folder:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace --all-features
cargo run -p briefcase-cli -- --help
```

The tests use stand-ins for the server. `tests/live.rs` needs a real one and a sign-in, so it is skipped unless you ask for it.

## Settings and addresses

The hosted address is `DEFAULT_API_URL` in `crates/briefcase-client/src/config.rs`, and Silicon Accounts is `DEFAULT_ACCOUNTS_URL` in `crates/briefcase-client/src/accounts.rs`. The command can use other addresses; its README says how.

## Things that surprise people

- The guides inside the command are copies. Edit [`docs/`](../../docs), then run `python3 scripts/sync-cli-docs.py` from the repository root.
- Publish the package before the command, and both only after the backend that fits them is live.
- Silicon Apps installs and updates the command: `silicon-apps install briefcase`.

Both crates are Apache-2.0.
