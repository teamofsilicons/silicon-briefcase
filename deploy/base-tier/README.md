# Briefcase base-tier hosting

The current production topology is a single ARM64 EC2 instance with Nginx TLS
termination and the API, worker and website as systemd services. There is no
load balancer or autoscaling refresh in this deployment path. The older
CloudFormation/ASG scripts are retained for infrastructure history and must not
be used to update the base-tier host.

## Releases

`install-native.sh` runs Briefcase on the host itself, without containers. The
`service-images` workflow builds `briefcase-native-arm64.tar.gz` for it: the three
programs, the website, Node and the script. Copy the tarball to a folder on disk
(`/tmp` is in memory), then run as root, with the sha256 and the commit from the build:

```sh
echo "SHA256  briefcase-native-arm64.tar.gz" | sha256sum --check &&
tar -xzf briefcase-native-arm64.tar.gz ./install-native.sh &&
bash install-native.sh briefcase-native-arm64.tar.gz SHA256 COMMIT
```

Add `web` or `backend` to release only that part. The script checks everything and
runs the migrations while the running version still serves. Then it switches the API
and worker, and after them the website, and waits until they answer. A failure at any
point brings back what ran before: the containers the first time, the previous release
later. The containers are stopped and disabled, never deleted.

- **Go back by hand:** `bash /opt/silicon-briefcase/current-backend/install-native.sh rollback`,
  with `web` or `backend` for one part. Migrations stay, so check first that the older
  programs can use the newer tables.
- **Settings** stay in `/etc/silicon-briefcase/accounts/{api,worker}.env` and
  `/etc/silicon-briefcase/accounts-web.env`. Settings that are not in the AWS secret go in
  `api.extra.env`, `worker.extra.env` or `accounts-web.extra.env` beside them, one
  `KEY=value` a line; they win over the first file. Every release turns both into the
  `*.systemd.env` file the service reads, so run the same release again after a change.
  The live host has these, none of them secret:

  ```sh
  # accounts/api.extra.env
  BRIEFCASE_FILES_URL=https://d2o00dsgh91dpx.cloudfront.net
  BRIEFCASE_S3_ACCELERATE=true
  BRIEFCASE_DATABASE_MAX_CONNECTIONS=10
  # accounts/worker.extra.env
  BRIEFCASE_RENDER_FUNCTION=silicon-briefcase-production-render
  BRIEFCASE_DATABASE_MAX_CONNECTIONS=4
  # accounts-web.extra.env, one line: the files CDN and both upload addresses of the bucket
  TRANSFER_ORIGINS=https://d2o00dsgh91dpx.cloudfront.net,https://silicon-briefcase-production-234951665042-us-east-1.s3-accelerate.amazonaws.com,https://silicon-briefcase-production-234951665042-us-east-1.s3.us-east-1.amazonaws.com
  ```
- **Logs:** `journalctl -u briefcase-api`, `-u briefcase-worker` or `-u briefcase-web`.
- **On disk:** the last three releases in `/opt/silicon-briefcase/releases`; the links
  `current-*` and `previous-*` beside it say what runs and what ran before.
- **Memory:** the first release adds a 1 GB swap file. The host has 910 MB, and without swap
  one busy moment makes the kernel kill a service.

`install-accounts-runtime.sh` and `install-accounts-web.sh` release the containers. They
also copy the AWS secret into the settings files, which `install-native.sh` does not:
after a change in the secret, make the same change in the settings files.

`accounts-api.nginx.conf` (the backend, `backend.briefcase.teamofsilicons.com`) and
`accounts-browser.nginx.conf` (the website) are the public ingress. The website is to
run on Vercel (`web/vercel.json`); once `briefcase.teamofsilicons.com` points there and
its sign-ins have been checked, remove its service, files and settings from this host.
Nginx compresses text answers of 1 KB or more. A compressed file download has a weak
`ETag` (`W/"..."`) and no `Content-Length`; part of a file (206) is never compressed.
The website on port **4319** is the only public Briefcase UI. IAM callbacks are
rejected and old `/browser/*` and `/assets/*` routes return 410. Historical file
addresses go to the Accounts resolver; no request is forwarded to the IAM web.

The shared Organizations app-session API is deployed. Apply migration 0053 and
deploy the Briefcase API/worker, web, and matching CLI/client. Follow the concrete checks in
[Organizations release](../RELEASE-organizations.md). Keep existing storage and
migration history; removing IAM authentication does not authorize deleting files.

The following host notes describe the historical runtime. Do not install its
`browser.nginx.conf` over the Accounts ingress. The host may still have a
`base-tier.conf` that answers 410 for `backend.briefcase.teamofsilicons.com`; remove
it when `accounts-api.nginx.conf` takes that name, or Nginx may keep using it.

## Ingress and uploads

Install `browser.nginx.conf` as `/etc/nginx/conf.d/briefcase-web.conf`. Existing
Certbot certificates remain at the paths in it. Back up the configuration,
run `nginx -t`, and reload Nginx only after validation succeeds. A reload keeps
existing connections alive.

Only the normal raw upload, one-request OBO upload, delegated content transfer,
and browser upload locations receive the 5 TiB application ceiling. JSON and
webhook routes retain their lower limits. Raw uploads disable Nginx request
buffering so the proxy does not stage large bodies on its own disk. Their
900-second upstream read/write timeouts match the API upload deadline.

## CloudFront in front of the website and API

`deploy/aws/cloudfront.yaml` puts CloudFront in front of one host name. People
connect to a nearby edge, and AWS's own network carries the bytes to this host.
It decides nothing: every request still reaches Nginx and is authorized here, and
only `/_next/static/*` is cached. Use one stack per name, so each moves alone.

1. Install `cloudfront-realip.conf` in `/etc/nginx/conf.d/` and
   `network.sysctl.conf` as `/etc/sysctl.d/60-briefcase-network.conf`. Run
   `nginx -t`, reload Nginx, then `sysctl --system`. Both are safe without
   CloudFront. Refresh the address list from AWS's `ip-ranges.json`
   (`CLOUDFRONT_ORIGIN_FACING`) when logs start showing CloudFront addresses.
2. Create the stack. `OriginDomain` is a name that keeps pointing straight at
   this host: `docs.briefcase.teamofsilicons.com`. Never `HostName`, which would loop,
   and never move that name to CloudFront. `CertificateArn` is the us-east-1 certificate for
   `*.briefcase.teamofsilicons.com`.

   ```sh
   aws cloudformation deploy --stack-name briefcase-cdn-api \
     --template-file deploy/aws/cloudfront.yaml --parameter-overrides \
     HostName=backend.briefcase.teamofsilicons.com OriginDomain=docs.briefcase.teamofsilicons.com CertificateArn=ARN
   ```

3. Test it before any DNS change, with the real name and certificate:
   `curl --connect-to HOST:443:DISTRIBUTION.cloudfront.net:443 https://HOST/...`.
   Check sign-in, a byte range, a download and an upload over two minutes long.
4. Move the name with `deploy/dns.sh --host HOST --value DISTRIBUTION.cloudfront.net`.
   Read the dry run first: Namecheap replaces the whole zone. Then run
   `certbot renew --dry-run` on this host.

To move back, run `deploy/dns.sh --host HOST --type A --value ELASTIC_IP --apply`,
and keep the stack until the old answers have expired.

CloudFront waits 120 seconds for an answer once an upload has arrived. A file that
takes longer to store gets a 504; its retry sends only the missing parts to S3.

## Browser temporary storage

Create `/var/lib/silicon-briefcase/web-staging` owned by `65532:65532`, mode
`0700`. Install `web-upload.conf` as the systemd drop-in
`/etc/systemd/system/silicon-briefcase-web.service.d/upload.conf`; update its
image reference together with each browser release. Run `systemctl daemon-reload`
and restart the browser service.

Create `/var/lib/silicon-briefcase/web-sessions` owned by `65532:65532`, mode
`0700`, for the persistent `BRIEFCASE_WEB_SESSION_DIRECTORY` volume in the same
drop-in. It contains private IAM credentials and must be retained across image
updates. The gateway takes an exclusive process lock and verifies the saved API
and browser origin before loading sessions; run one gateway against this directory.
Sessions, pending login callbacks, refresh retries, and logout state survive
restarts. The first upgrade from the old memory-only gateway requires one new
sign-in because its old sessions were never stored. Local development defaults to
`.briefcase-web-sessions` in the working directory.

The container stays read-only except for its private staging and session volumes and small
temporary mount. The gateway checks available filesystem space, reserves an
additional 1 GiB of headroom, accounts for concurrent uploads, and removes staged
files after use. Provision disk capacity for the intended upload workload;
the 5 TiB protocol ceiling does not promise that a base-tier host can stage a
5 TiB file. Files remain private until the backend authorizes and publishes them.

## Updating application images

Build the frontend assets before building `Dockerfile.browser`; build both
images for `linux/arm64`, then push immutable release tags to ECR. Pull the
images on the host before changing service references. The API and worker use
the same backend image. The browser's effective image reference is in its
systemd drop-in, not just the base unit. Preserve the env files and their
credentials, IAM bindings, and mounted RDS CA bundle.

Apply migrations separately to both production and testing databases with each
database's migrator credential. Neither runtime role should acquire migration
permissions. Restart only changed services, check all three services and
container images, verify `/readyz`, then sign in and perform a real upload/read.
Keep previous image tags and unit/configuration backups available for rollback.
Do not roll database migrations backward as an application rollback step.

Briefcase records no telemetry: `install-accounts-runtime.sh` never copies
`BRIEFCASE_TELEMETRY*` keys from the secret and names any it finds for removal.
It keeps `BRIEFCASE_GEMINI_*` settings that exist only in the server's env files
and removes every other setting the secret no longer has, naming both. When the
API does not become ready or the worker keeps restarting, it puts the previous
settings and units back.

## Documentation

Build and check `docs-site`, pack `docs-site/dist` into a tarball, and extract it on
the host after comparing its SHA-256. Docker is stopped and disabled there since 5.5.0;
the units of the old containers start it again if they are ever needed.
Store releases beneath `/var/www/briefcase-docs/releases/<commit>`. After extraction,
explicitly run `chmod 0755 <release-directory>` so Nginx can traverse the release
even when the deployment shell uses `umask 077`. Check that nested directories are
traversable and static files are readable by Nginx, then verify `index.html` and
`openapi.yaml` before atomically replacing the `current` symlink. Check the public
docs page and OpenAPI URL after switching; HTTP 403 can indicate a directory-mode
error even when the extracted content and symlink are correct.

Point `docs.briefcase.teamofsilicons.com` at the host's Elastic IP with
`deploy/dns.sh --host docs.briefcase.teamofsilicons.com --type A --value <ip> --apply`.
The DNS helper preserves the existing zone and lets explicit arguments override
the deployment configuration. Establish an HTTP ACME webroot at `/var/www/certbot`,
issue a dedicated Certbot certificate, then install `docs.nginx.conf` as
`/etc/nginx/conf.d/briefcase-docs.conf`. Run `nginx -t` before reloading.
The docs use directory indexes and their own 404 page. Rollback changes only
the `current` symlink to the preceding release.
