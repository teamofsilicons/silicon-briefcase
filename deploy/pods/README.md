# Briefcase as pods

Last updated: 2026-12-26

A pod is one running copy of a program in its own small box. Any copy may stop at any moment, and nothing is lost: records are in Postgres, files are in S3.

| Program | What it does |
|---|---|
| `/briefcase-api` | Answers all requests, on port 8080 |
| `/briefcase-worker` | Emails, previews, search in the text of files, deleting for good. Answers `/healthz` and `/readyz` on port 8080 |
| `/briefcase-migrate` | Changes the tables, once before a new version starts. Only ever adds something |
| `/briefcase-check-files` | After files were copied to another bucket: reads every one and compares it with the database |

All four are in one image, the last target of the [Dockerfile](../../Dockerfile). What they need is in [pod.yaml](../pod.yaml), every setting in [.env.example](../../.env.example).

## Test it

```sh
docker build -t briefcase:pod .
deploy/pods/test.sh briefcase:pod
```

This needs Docker and `openssl` and nothing else. It starts Postgres 18, a storage that keeps versions ([S3Mock](https://github.com/adobe/S3Mock)) and stand-ins for Accounts, Contacts and Organizations, in a network without a way out. It runs the image as in production: read-only disk, 512 MB of memory, the database users of production, a verified database certificate, and at the storage only the rights that [pod.yaml](../pod.yaml) gives. It ends with 0 only if every test passed, and removes everything it started. GitHub runs it for pull requests to `staging` and every push there ([CI](../../.github/workflows/ci.yaml)).

| Test | What it shows |
|---|---|
| `start` | The programs start with the settings of production, say whether they are well, and end when told to |
| `moved` | Files saved in another bucket and region are read, restored and deleted in the present one, and no row changes. `briefcase-check-files` finds every single thing we break |
| `api` | Every call, as it is meant, without a sign-in, with somebody else's and with wrong input. Files of all sizes. Everything is still there after a restart |
| `rows` | One account sees and changes nothing of another one, asked directly in the database |
| `uploads` | Uploads that break in every way, a program killed in the middle of one, and six files of 300 MB at once |
| `two-copies` | Two copies and two workers side by side behave like one, also when one of them stops or dies. [two-copies.sh](two-copies.sh) runs only this one |

## Good to know

- **Large uploads wait in the bucket**, in the folder `staging`, not on the disk. Up to 8 MB of each body are in `/tmp`, for at most 256 MB in one copy. That is about 32 slow uploads at once. After that every new upload, small ones too, waits 45 seconds and is then told to try again.
- **An update ends uploads that need longer than about 20 seconds more.** They get a 503 with `upload_interrupted` and `Retry-After`, nothing of them is saved, and sending them again under the same key works. Files that a browser sends straight to the bucket go on.
- **After a copy was killed, the same upload may be refused for up to 5 minutes**, because the killed copy could still be at work.
- **If the program dies between the bucket and the database**, a file of up to 100 MB stays in the bucket and nobody finds it. This was so before pods as well. `briefcase-check-files` counts it as left over.
- **`BRIEFCASE_S3_FORMER_BUCKET`** translates the name and the region of saved rows. It never applies to a bucket that belongs to an account.
- **The database users may have other names**, such as `briefcase_accounts_api`. The programs take the user from the address, and a migration gives rights to a user only if it exists.

## Several copies

`pod.yaml` allows up to six copies of the API and three workers. No copy keeps anything the others need: the only things in memory are Accounts' public keys, connections and the bodies of uploads that are arriving. [two-copies.mjs](test/two-copies.mjs) proves it with two of each.

- **What one copy saves or forbids counts at the others with the next request.** Rights, links and sign-ins are never kept in memory.
- **The parts of an upload may be handled by different copies.** If one of them dies, another goes on where it was.
- **Changes at the same moment are put in order by the database.** Sixteen new versions of one file at once are sixteen versions.
- **All workers send emails, each email once.** The rest of their work, such as previews, search and deleting for good, is done by one worker at a time. If it dies, another takes over within a minute.
- **The one exception:** if a worker is killed while Postmark is taking an email, nobody can know whether it went out, so it is sent again. That is at most four emails. A worker that is stopped in the normal way finishes them first.
- **A deletion that was running when its worker died** is tried again after about half an hour, because the dead worker could still be at work. Nothing is deleted or counted twice.
