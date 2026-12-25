# Briefcase 5.1 — the Silicon Accounts look

The website was replaced on 2026-11-17 at 21:31 UTC. Only the web service
changed; the API, worker, database, docs and CLI stay on 5.1.0 (`98a9b15`).
Release evidence is in `verification-accounts-look-production-2026-11-18.json`.

## Behavior

- The website now uses Silicon Accounts' interface: the npm package
  `@teamofsilicons/silicon-ui` 0.5.0 (replacing the vendored copy), Accounts'
  tokens and base styles, system-ui type, and the 56px top bar with the 248px
  sidebar, ⌘K command menu, phone bottom sheet and number-key shortcuts.
- Every workspace page uses Accounts' page bar and boxed sections: files,
  shared, recent, bin, file details, contacts, organizations, notifications,
  settings, My Silicons and shared links. Button labels are Title Case.
- The landing, sign-in and error pages, icons and link-preview image use the
  neutral Accounts palette. The cream palette and its bundled fonts were removed.
- No API, session or routing behavior changed. The notifications count in the
  sidebar uses its own query key so the Notifications page hydrates cleanly.

## Deployment

The deployed source is merge commit `4bf1483afff1841db5a0e74e367a0082636c5c57`
of [PR #48](https://github.com/teamofsilicons/silicon-briefcase/pull/48). The
`service-images` run on that commit built the ARM64 web candidate. Its archive
checksum, `SOURCE_REVISION` and image revision label were verified before it
was pushed to ECR under the immutable tag `accounts-look-5.1.0-4bf1483-web`.

One SSM command backed up the web unit and its drop-in directory to
`/var/lib/silicon-briefcase/releases/accounts-look-5.1.0-4bf1483`, pulled the
image by digest, checked its revision and architecture, replaced only the image
digest in `silicon-briefcase-accounts-web.service`, and restarted that service.
The web configuration file (hash unchanged), session encryption key and the
durable session volume `/var/lib/briefcase-browser-sessions` were preserved.
Deployment used the `silicon-deployment` AWS profile.

For rollback, restore the saved unit and restart the web service:

```sh
cp -p /var/lib/silicon-briefcase/releases/accounts-look-5.1.0-4bf1483/web.service \
  /etc/systemd/system/silicon-briefcase-accounts-web.service
systemctl daemon-reload && systemctl restart silicon-briefcase-accounts-web
```

The previous image (`contacts-5.1.0-98a9b15-web`) remains in ECR.

## Verification

All four CI jobs and all three service image builds passed. Web typecheck,
lint, 60 unit tests, the production build and nine focused browser scenarios
(organizations and people, including mobile and accessibility checks) passed.
Every page was checked against fixture data at desktop and phone widths, and a
local production build was checked under the production CSP.

After activation, the web service was active with no restarts or OOM, used
60 MiB of its 384 MiB limit, and ran revision `4bf1483`. API `/readyz`
returned 200; API and worker were untouched. Publicly, `/`, `/sign-in`,
`/og.png`, `/manifest.webmanifest` and `/icon.svg` returned 200 and anonymous
`/files` redirected. The live CSP matched the tested one. In a real browser,
the sign-in page and an existing signed-in session's My files page rendered
the new shell and file list with no console errors or horizontal overflow.

Not covered: no browser session was created for `si:saket-agents`, so the live
signed-in check was a read-only look at an existing session; nothing was
changed in that account. The full e2e suite, which needs a local Accounts
stack, was not run.
