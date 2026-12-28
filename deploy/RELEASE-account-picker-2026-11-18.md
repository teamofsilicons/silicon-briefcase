# Briefcase 5.2 — Accounts' account picker, steadier pages

The website was replaced on 2026-11-17 at 23:08 UTC. Only the web service
changed; the API and worker stay on the 5.2.0 release from `2f8ec22`
(incoming shares, PR #49), which another session activated at 22:52 UTC.
Release evidence is in `verification-account-picker-production-2026-11-18.json`.

## Behavior

- The account menu is Silicon Accounts' profile menu: every account signed in
  to Briefcase on this browser, name above id, a check on the current one, then
  Add Another Account, Your Accounts and Sign Out (a bottom sheet on phones).
  A work account's line names its organization. Organizations shows the same
  list as a section. The sidebar's workspace switcher is removed.
- The other accounts are one sealed, httpOnly cookie (`__Host-briefcase_accounts`)
  of durable session ids. `GET /auth/accounts` lists them without tokens;
  `POST /auth/accounts/switch` (same-origin) makes one current. A new sign-in
  keeps the previous account; Sign Out ends every account on the browser.
- Lists load as row-shaped placeholders; titles know personal or work from the
  first render; the file dialog keeps one size and place; tab strips hug their
  labels; removing a member asks first.

## Deployment

The deployed source is merge commit `02e3b10100470f315f9428d37f15469bec65cd6a`
of [PR #50](https://github.com/teamofsilicons/silicon-briefcase/pull/50), on top
of 5.2.0 (`2f8ec22`). The `service-images` run on that commit built the ARM64
web candidate. Its archive checksum, `SOURCE_REVISION` and image revision label
were verified before it was pushed to ECR as `account-picker-5.2.0-02e3b10-web`.

One SSM command backed up the web unit and drop-ins to
`/var/lib/silicon-briefcase/releases/account-picker-5.2.0-02e3b10`, pulled the
image by digest, checked its revision and architecture, replaced only the image
digest in `silicon-briefcase-accounts-web.service` (from the 5.2.0 web image)
and restarted it. The web configuration (hash unchanged), session encryption key
and session volume were preserved. AWS profile: `silicon-deployment`.

A first attempt, a web image built from the branch commit `53c4c47` (pushed as
`account-picker-5.1.0-53c4c47-web`), was refused by the activation script
before any change, because the unit no longer named the expected image: 5.2.0
had gone live in the meantime. That image lacks 5.2.0's Settings change and was
never deployed. Its backup directory `account-picker-5.1.0-53c4c47` holds a copy
of the 5.2.0 web unit.

Rollback: restore the saved unit and restart the web service.

```sh
cp -p /var/lib/silicon-briefcase/releases/account-picker-5.2.0-02e3b10/web.service \
  /etc/systemd/system/silicon-briefcase-accounts-web.service
systemctl daemon-reload && systemctl restart silicon-briefcase-accounts-web
```

## Verification

CI's four jobs and the image builds passed. On the merged commit: typecheck,
lint, 65 unit tests (5 new for accounts) and nine focused browser scenarios.

After activation the web service ran `02e3b10` with no restarts or OOM (58 MiB
of 384 MiB); API and worker stayed active on 5.2.0. Publicly, `/`, `/sign-in`,
`/og.png` and `/manifest.webmanifest` returned 200, anonymous `/files`
redirected, `GET /auth/accounts` without a session answered 401 and a
cross-site switch 403. In a real browser, an existing signed-in session's My
files page showed the new sidebar and toolbar, `/auth/accounts` answered 200,
and the account menu listed the current account with its actions, with no
console errors or horizontal overflow.

Not covered: no account was switched or added in production (that needs a
second real account signed in); switching both ways, the phone sheet and the
cookie rules were verified locally and by unit tests. The full e2e suite was
not run.
