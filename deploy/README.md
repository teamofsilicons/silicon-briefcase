# Deploying Silicon Briefcase

Last updated: 2026-12-26

## What this is

Everything that puts Briefcase on a server. One ARM64 host runs the backend, its worker and the website as systemd services behind Nginx. CloudFront stands in front of the public names. The commands for a release are in [`base-tier/README.md`](base-tier/README.md#releases); this page says what each file is for.

| Path | What it is | Used today |
| --- | --- | --- |
| [`base-tier/install-native.sh`](base-tier/install-native.sh) | Installs a release, or goes back to the one before | Yes |
| `base-tier/accounts-api.nginx.conf`, `accounts-browser.nginx.conf`, `docs.nginx.conf`, `cloudfront-realip.conf` | What Nginx serves | Yes |
| [`render/`](render/README.md) | The function that reads untrusted files and makes previews. It is released by itself. | Yes |
| `aws/cloudfront.yaml`, `aws/files.yaml` | CloudFront in front of a public name, and in front of the files in storage | Yes |
| `dns.sh` | Changes one DNS record at Namecheap. It only shows the change until you add `--apply`. | Yes |
| `postgres/001_runtime_roles.sql` | The two database roles, for a local database | Local only |
| `base-tier/install-accounts-*.sh` | Installs the older container releases | Only to go back |
| `deploy.sh`, `aws/production.yaml`, `aws/EDGE.md`, `aws/edge*` | The earlier setup with a load balancer | No, a record. Do not run them. |
| `RELEASE-*.md`, `base-tier/release-*.md` | What was done and checked at earlier releases | Records |

## How a release goes

1. After every merge to `main`, the workflow `service-images` builds one file with the three programs, the website, Node and the install script.
2. A person copies it to the host and runs `install-native.sh` with the file's checksum and commit.
3. The script checks the file and runs the migrations while the running version still serves.
4. It switches the backend and the worker, then the website, and waits until each answers. If one does not, the version before it comes back.

GitHub only builds. Nothing is installed until a person does it.

## Test it

```sh
python3 deploy/base-tier/test-native.py
python3 deploy/base-tier/test-accounts-runtime.py
python3 deploy/base-tier/test-cohosting.py      # needs Nginx, so run it on Linux
```

## Settings and addresses

The settings are in files on the host that only root reads; [`base-tier/README.md`](base-tier/README.md#releases) names them. Their secret values come from AWS Secrets Manager. The names of the settings are in [`.env.example`](../.env.example) for the backend and in [`web/README.md`](../web/README.md) for the website. Public names are in the Nginx files.

## Where data is kept

Names and rights are in PostgreSQL, and files in S3, both outside the host. Website sign-ins are in a file on the host, so keep it when the host is replaced, or everybody signs in again.

## Things that surprise people

- Going back does not undo migrations. Check first that the older programs can use the newer tables.
- A change in the AWS secret does not reach the host by itself. Make the same change in the settings files, then run the same release again.
- `/tmp` on the host is in memory. Copy a release to a folder on disk.
- The website is ready to run on Vercel (`web/vercel.json`). Until its name points there, this host serves it.
