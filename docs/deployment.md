# Deploying Silicon Briefcase

Briefcase runs an API and a durable worker from one pod image. The migration job applies
additive changes before rollout. Use the [release guide](../deploy/README.md) and
[pod configuration](../deploy/pod.yaml) for the runtime settings and service roles.

## Before rollout

- Run the [local checks](../README.md#local-checks) and `deploy/pods/test.sh briefcase:pod`
  after `docker build -t briefcase:pod .`. The pod test uses isolated storage and stand-ins.
- Use separate PostgreSQL roles. The API must obey row security. Only the worker needs
  cross-drive access. Use a versioned S3 bucket. Keep the render function separate.
- Point Vercel at `web` on `website` and `docs-site` on `website-docs`. Include files outside
  `docs-site` for Markdown and OpenAPI. Configure the [website session store](../web/README.md)
  before sign-in. Backend and website credentials are runtime settings.

## Promotion and rollback

A staging push runs CI and stores the candidate. Merge tested staging into main. Check the
Backend run, both sites, API and worker readiness, sign-in, a file upload and a download.
The rollout uses `/readyz` for readiness and `/healthz` for liveness. A rollback changes
programs and website branches, never the database. Keep the previous image compatible.
