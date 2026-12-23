# Silicon Briefcase redesign

Briefcase is the file system for Team of Silicons. A person can manage a drive in Briefcase, finish a task inside another interface, or ask a Silicon to work on the same file through the API.

**Current work · Phase 2, task 2.1** — My files opens at the current drive’s root. Folder tiles, file sorting and upload destinations are implemented locally. Desktop, mobile and local Accounts checks remain open for both My files and the shared-file journey in 1.3.

## Working rules

| Request | Where the file lives | What the person sees |
| --- | --- | --- |
| “Scout, clean up my Orders.csv.” | Maya’s drive, same entry | My files, with a new version saved by Scout |
| “Scout, make a weekly summary.” | Scout’s drive, new entry | Shared with me once the share is active |
| “Let me edit Scout’s report.” | Scout’s drive, same entry | Shared with me, with Maya’s revision if allowed |
| “Save my own copy.” | Maya’s chosen destination, new entry | An independent file with its own history |

The drive owner, sender, version author and app can all differ. Each interface checks what the acting account may do. A custodian managing a Silicon’s drive still acts as themselves. Sending a reference alone grants no access.

## Delivery order

| Phase | Outcome to demonstrate | Depends on |
| --- | --- | --- |
| 1 | Recognize and open a shared file | Existing shared listing and entry APIs |
| 2 | Store, find and recover personal or work files | 1 |
| 3 | Give, receive and remove access | 1, existing sharing API |
| 4 | Work with a Silicon on an original or a new result | 2 and 3 |
| 5 | Complete the same task inside another ToS interface | 1 and 3 for picking and sharing, 4 for delivery |
| 6 | Render the same file through a custom interface | 5 |

Checkboxes track redesign work in this repo. A checked implementation is local until released. For each task, walk the flow with sample data, build with [Silicon UI](web/DESIGN.md), test the failure case and record any remaining verification. Reuse the [browser](docs/browser.md), [API](docs/interfaces.md) and [CLI](docs/cli/README.md) capabilities already available.

## Phase 1 · Recognize and open a shared file

Maya remembers who sent the report. She opens **Shared with me**, filters by sender, checks the file and returns to the same results.

### 1.1 Establish file identity

- [x] Keep the drive owner and actual senders from the shared listing separate, even after an entry refresh.
- [x] Match accounts by UUID. Show a saved contact name where available. Never invent a sender.
- [x] Describe effective access in plain language. Keep adding to a folder distinct from editing its contents.

### 1.2 Use the same information in each view

- [x] Show the drive, sender and access in both list and grid, including the case where the owner shared it directly.
- [x] Open files in Preview, folders in their directory and the Details action on Details. Preserve the Bin restore flow.
- [x] Show the location and relevant accounts in Details. Keep the current filters when the dialog closes.

### 1.3 Verify the return visit

- [x] Test a Silicon owner, a different sender, a missing sender and separate add and edit rights.
- [ ] Check desktop and narrow layouts with an isolated account, including keyboard access and long names.
- [ ] Repeat the share and reopen journey against the local Accounts and storage stack.

**Verification** • [File identity tests](web/tests/file-identity.test.ts) cover account matching and rights. The [browser scenario](web/e2e/people.spec.ts) uses two files named Weekly sales.csv. Run it with the isolated workspace fixtures before repeating the journey on the [local test stack](web/README.md#verify). Keep test uploads off live accounts.

**Exit check** • From two similarly named files, Maya can choose the right drive, identify the sender, tell whether she can edit and return to her filtered list.

## Phase 2 · Make the standalone drive dependable

Maya switches to work, uploads three files to Sales, corrects one and finds it a week later.

### 2.1 Know where you are

- [x] Show account, drive and folder before upload. Distinguish a managed Silicon drive from a shared folder.
- [x] Prototype six direct destinations on `compact`. My files, Recent, Shared with me, My Silicons, Notifications and Bin stay visible. More opens Share review, Contacts, Organizations and Settings.
- [ ] Define first use, empty folder, permission failure, account switch and full storage states.

**Compact navigation** • Opening a shared folder keeps Shared with me selected. Managing a Silicon’s drive highlights My Silicons. Check the expanded sidebar, icon strip and phone menu with the same account. The original number keys still open their pages. Empty searches return focus to the file search field when cleared. A failed next page retries in place.

**Home screen** • For a new drive, Maya chooses files or creates her first folder. On return, she sees her folders first and can open a file directly below them. Work that Scout shares from its own drive stays in Shared with me. The [directory tests](web/tests/directory.test.ts) cover grouping, account context and destinations. The [browser scenarios](web/e2e/organizations.spec.ts) cover sorting, navigation, a narrow screen and first use.

### 2.2 Save and organize

- [ ] Test drag and drop, folder creation, individual progress, cancel and retry without repeating successful uploads.
- [ ] On a filename collision, explain who can see the revision. Offer a new version or a renamed upload where allowed.
- [ ] Walk rename, move and multi-selection through partial failures. Verify API support before offering independent copies.

### 2.3 Find and undo

- [ ] Distinguish search across accessible files, drive filters and sender filters. Restore the query, scroll and selected file on return.
- [ ] Show version author, time and app when known. Restore as a new version and link to activity.
- [ ] Show the ordinary 45-day Bin deadline and explain permanent deletion before a timed file is removed.

**Exit check** • After one failed upload and a mistaken revision, Maya can recover the intended file without duplicating the other two.

## Phase 3 · Make sharing predictable

Maya gives Scout access to one file, checks whether delivery succeeded and later removes access.

### 3.1 Choose the recipient and rights

- [ ] Resolve the exact Carbon, Silicon, team or organization. Show the work context and folder inheritance.
- [ ] Explain view, add and edit. Switch the displayed choice to read-only when expiry requires it.

### 3.2 Receive the file

- [ ] Show granted, awaiting review and failed separately. Allow withdrawal of a pending offer.
- [ ] Explain accepting one file versus allowing the sender. Verify pending items appear in review and active shares in Shared with me.

### 3.3 Revoke safely

- [ ] Separate copying a private URL from enabling a public link. Show expiry and any inherited link.
- [ ] After revocation, recheck direct, folder, team and organization access. Explain remaining access where the service can establish it.

**Exit check** • Both parties can predict who can open the original before and after revocation, including a person who also has team access.

## Phase 4 · Work with a Silicon

Run the two requests in the first table with the same source and two independent accounts.

### 4.1 Resolve the input

- [ ] Pass the stable entry ID and identify the acting account. Verify read access for a summary and update access for an edit.
- [ ] If access is missing, request only the necessary permission and preserve the task while it is pending.

### 4.2 Save the intended result

- [ ] For an edit, keep the original entry and drive. Verify whether the service supports a conditional save before promising conflict protection.
- [ ] For a new result, save on the Silicon’s drive and share the returned entry. Retry a failed share without creating another output.

### 4.3 Confirm delivery

- [ ] Give a human a link and a clear outcome. Return the entry ID, known version, drive and share status to the agent.
- [ ] Exercise a moved source, an intervening edit, an interrupted save and a pending share through the API or CLI.

**Exit check** • The two requests lead to the expected drive and version history. An upload alone never produces a “shared” confirmation.

## Phase 5 · Provide standard controls for ToS interfaces

Maya picks a source, shares it with Scout and reads the result without leaving a conversation.

### 5.1 Pick and attach

- [ ] Reuse file identity in an account-aware picker and a compact attachment. Keep the message draft on cancellation.
- [ ] Check recipient access before sending. Reuse the sharing controls when a grant is needed.

### 5.2 Preview and reopen

- [ ] Offer inline preview, download where allowed, Open in Briefcase and a return to the conversation.
- [ ] Prototype live links with an “Updated since sharing” indicator. Verify version retrieval separately for approval workflows.

### 5.3 Validate the host integration

- [ ] Document component inputs, allowed actions, events and error states. Keep host navigation and credentials outside the viewer.
- [ ] Test a narrow conversation, keyboard focus return, expired access and account switching with a sample host.

**Exit check** • The attachment and standalone file open the same entry. A viewer who loses access sees no cached preview after the next permission check.

## Phase 6 · Support custom views and release

The standard viewer shows Weekly sales.csv as a table. A sales interface charts the same data.

### 6.1 Build one reference integration

- [ ] Load the same entry and version through the API. Keep drive, viewer, access and Open in Briefcase consistent.
- [ ] Offer an accessible table and a standard fallback for unsupported or malformed files.

### 6.2 Check boundaries

- [ ] Test full clients and [delegated apps](docs/obo.md) separately. Recheck permissions on open, return and account change.
- [ ] Verify that an expired share removes both rendered data and cached charts once detected.

### 6.3 Prepare release

- [ ] Repeat the ownership scenarios on desktop and mobile, including keyboard, reduced motion, slow responses and retry.
- [ ] Run the [web checks](web/README.md#verify) and relevant API and CLI tests. Document compatibility, remaining gaps and rollback before rollout.

**Exit check** • The same revision produces matching totals in both views, with the same access limits, an accessible fallback and a working route to the original.
