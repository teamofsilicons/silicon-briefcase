# Deploying Silicon Briefcase

Last updated: 2026-12-29

The API and worker run as separate pods from one image. The migration job runs first.
PostgreSQL holds metadata and permissions. S3 holds file bytes. The [render function](render/README.md)
is released separately. Vercel serves the [website](../web/README.md) and [docs](../docs-site/README.md).

## Release

1. A push to `staging` tests the changes and stores the image. The package workflow checks
   [the CLI version](packages.toml) and builds new packages on six native runners.
2. Merge the tested commit through `staging` into `main`. The shared Backend workflow promotes
   that image. When the pods are ready it moves `website` and `website-docs` for changed sites.
   Both branches must already point to their live commits. The release watches the backend for
   15 minutes and rolls the sites back with it on failure. Migrations must also work with the old image.
3. CLI publication follows a successful deploy. Configure the release environment and trusted
   publisher before enabling `SILICON_PACKAGES`. See `DEPLOYS.md` in silicon-infrastructure.
   Keep the client crate release separate. Add `release-notes/VERSION.md` with each CLI version.

See [deployment](../docs/deployment.md) and the [local checks](../README.md#local-checks).
`RELEASE-*` and dated reports describe past releases.
