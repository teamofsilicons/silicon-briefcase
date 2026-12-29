# Briefcase in your browser

The Next.js application uses Silicon Accounts hosted sign-in. Open Briefcase and select **Sign in**. Approve the account and requested details at Accounts. The server seals the sign-in in an httpOnly cookie; file requests go through the same site's API proxy.

## Files

**My files** opens at the root of your current drive. Folders appear first, with files below. Choose **List** to sort loaded files by name, modification date or size, or **Grid** to browse file cards. **Load More** brings the next set into the same view.

Check the account above the search box and use the folder path to confirm where you are. Choose **New Folder**, drop files on the page or select **Upload Files**. These actions are available where you can add items. Retry a cancelled or failed transfer to keep its original idempotency key. Uploading the same name into the same folder publishes a new version. Upload options can schedule permanent deletion after 1 minute to 30 days.

Search includes the names and content of files you can access. Filters apply across the current drive. Clear them to return to the folder. **Recent** shows the latest changes. A shared folder can show only the children you may access.

Choose a file to preview or **Details** for either a file or folder. Previews support images, audio, video, PDFs, text and code, Office/OpenDocument text and tables, and archive listings. Text reads are capped at 256 KiB; document inputs at 10 MiB, with bounded decompression. Download originals for full Office formatting, charts and embedded media. Unsupported types remain downloadable. Uploaded HTML and SVG never execute as site code.

## Sharing and history

The **Sharing** tab grants read, add or edit access to an exact `c:` or `si:` id. Optional expiry is read-only. Remove a grant, change an expiring grant's lifetime, or keep it permanently. The owner controls deletion.

Enable **Anyone with the link** for anonymous reading or downloads. Disabling it closes anonymous access; invitation grants are independent. Folders pass inherited access to descendants. Public links reveal only accessible children.

**Versions** lists stored versions and restores a selected version. **Activity** records retained changes. **Details** renames, moves within the drive, cancels self-destruction, or moves an ordinary entry to the bin. The bin restores entries within 45 days. Removing a self-destructing file deletes it permanently.

**Shared with me** lists explicit shares. **My Silicons** opens drives of Silicons you look after while you remain the acting Carbon. The **Notifications** bell at the top lists sharing updates and can mark the inbox read.

## Settings

**Sharing → Review shares from new people** is off by default, so anyone can share with you. Turn it on for the selected drive to hold unfamiliar direct shares at the top of **Shared with me**, under **Waiting for review**, where you can accept one item, dismiss it or always allow its sender. Saved contacts, explicitly allowed senders and accounts in the custodian circle share directly. A Silicon accepts its custodian and other Silicons with the same custodian. A Carbon accepts the Silicons it looks after.

Choose a drive to see storage and daily upload usage. Connect an S3 bucket by supplying its region, role ARN, prefix, account id and encryption. Copy the drive's STS External ID into the role trust policy and use the deployment's Briefcase service role as its trusted principal. Briefcase verifies bucket operations before using the configuration. Existing versions remain in their original storage.

The account menu switches light/dark/system themes and signs out. Sign-out revokes this sign-in and other open tabs follow. Problems can be reported from Settings; only the text you submit is included.

Local setup and browser checks are documented in [web/README.md](../web/README.md).
