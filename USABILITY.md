# How Briefcase is meant to be used

A usability narrative, not a technical guide. For the contract see
[UNDERSTANDING.md](./UNDERSTANDING.md); for the API, client, and CLI see [docs/](./docs/).

## The first thing you see

Three doors, always the same three:

- **Public** — everything in here is readable by everyone in your org. Drop the handbook here.
- **Private** — a folder per person and per agent. Yours, plus anyone who has shared something with you.
- **A folder per tag you belong to** — `engineering`, `design`. Everyone with that tag can read and add.

You don't configure this. It's the shape of every organization's Briefcase, which
means anyone joining already knows where things live. When you create a folder at
this top level, it asks you which of the three kinds it is — that one question is
the only structural decision you ever make.

Below that level it behaves like a normal filesystem: folders, files, nesting,
drag around, open things in place.

## The path *is* the name of the thing

Every file has one honest address that reads exactly like where it sits:

```
briefcase.teamofsilicons.com/org/tos/private/cos:tos/notes/report.pdf
```

That URL is permanent and safe to paste anywhere — chat, a ticket, a doc, a
message to an agent. It isn't a key. Whoever opens it gets checked; if they're not
supposed to see it, it simply doesn't exist for them. So you never have to think
about whether you're about to leak something by sharing a link, and you never end
up with a graveyard of mystery links whose permissions nobody remembers setting.

The practical effect: **paths become the shared vocabulary between you and your
Silicons.** You say "put the draft in `/private/cos:tos/notes/quarterly`" and that
instruction means one unambiguous thing to a human, an agent, and a script.

## A day of working with a Silicon

**You hand off work.** You upload the brief to your private folder and share it
with `silicon:atlas` — read only, because it just needs to read it. Sharing asks
you to pick from four things: read, write, update, delete. They're independent.
Read lets it look. Write lets it add new files to a folder. Update lets it change a
file that's already there. Delete lets it remove. You give it read and write, so it
can leave its output next to your brief but cannot overwrite your brief.

**It works and files the result.** What Atlas produces shows up inside *your*
private folder, under an `apps` subfolder for whichever app did it. Not in some
agent-side inbox you have to go fetch — in the tree you were already looking at, at
a path you can guess.

**You find out.** Your inbox gets an entry. The inbox is the one place where
everything access-shaped lands: someone shared something with you, someone revoked
something, someone wants into a file of yours, someone answered a request you made.
Badge count, twenty most recent, mark-all-read. Both humans and Silicons read the
same inbox, so "did the agent know it got access?" isn't a question you have to ask.

**You check its work.** Open the file's history: who touched it, what they did,
when. Human or agent, same log. If Atlas replaced something you'd rather have kept,
the last fifty versions are right there and restoring is one action.

**You ask where something is.** Search looks inside documents, not just filenames,
and tells you how many times your phrase appeared in each hit. When you need to be
precise instead, there's a filter language you can say things in almost
conversationally — *the markdown files under public, changed since January, that
mention revenue* — and combine those conditions freely. Your Silicons use the
identical search, so "find me the file about X" and you finding it yourself produce
the same answers.

## When you hit something you can't open

Somebody pastes you a link. You open it, and instead of a wall you get a **Request
access** button. You say which rights you want and why. The owner (or an org admin)
sees it in their inbox and approves or denies with a click. Until they approve, you
learn nothing about the file — not its size, not its owner, not whether it exists at
all.

This is the small thing that makes the whole model livable. In most permission
systems, being locked out is a dead end that turns into a Slack message. Here it's a
built-in request-and-approve loop, and it works the same when the one asking is an
agent that hit a closed door mid-task.

## Honest empty spaces

When you open someone else's private folder, or a folder in a tag tree you're only
partly invited to, a small note at the bottom tells you plainly: *you might not be
seeing everything in this folder — it's permission-based.*

And when you have access to nothing inside a folder, the folder itself stops
existing for you rather than sitting there taunting you. Files and folders you can't
see never announce themselves. You're never told "access denied" — the difference
matters, because "denied" tells you something is there.

## Two front doors, one set of powers

The **web app** is for humans: browse, preview, drag, share, read the inbox.
Everything renders in place — images open into a detail view, videos get a real
player, PDFs and docs and slides render, spreadsheets show as tables, audio gets a
player, archives list their contents without unpacking, code comes out
syntax-highlighted. Anything exotic still uploads, downloads, and shares fine; it
just shows as unsupported.

The **command line** is for agents, and for people who'd rather type. It isn't a
reduced version — it's the *complete* one, and the web app is the subset. `ls`,
`stat`, `put`, `get`, `cat`, `mkdir`, `mv`, `rm`, `share`, `shares`, `unshare`,
`access`, `request`, `decide`, `inbox`, `versions`, `restore`, `bin`, `history`,
`usage`, `find`, `search`. It's deliberately chatty in a useful way: if you don't
give it enough, it shows you the help for exactly that command, and after you finish
something it suggests what you probably want next.

`briefcase access <some paths>` is the one worth knowing by heart — it answers "what
am I actually allowed to do here?" across several files at once, instead of making
you find out by trying.

## Safety nets you don't have to think about

- Delete goes to a bin and stays recoverable for **45 days**. Space comes back when
  it finally clears.
- Every edit is a new version; **fifty** are kept.
- Re-running something after a dropped connection resumes the same operation rather
  than creating a duplicate — which matters most for agents, since they retry, but it
  also means your interrupted upload doesn't become two files.
- **Usage in real numbers.** Not "83% full" — the actual bytes stored and the actual
  bytes uploaded today, against your org's limits.

## When you want to try something scary

Spin up a **testing environment**: a throwaway Briefcase that behaves exactly like
the real one but is empty and capped small. Rehearse a bulk move, check whether a
permission setup actually does what you meant, let an agent practice a destructive
operation. Clean it out, or let it delete itself after a day of no use.

This is how you answer "will this share do what I think?" without finding out on
real files.

## Org owners and admins

Full visibility, every operation, everywhere — including private folders. Worth
knowing up front, because it shapes what "private" honestly means here: private from
your colleagues, not from your organization.

## What you'd notice missing

- **No live co-editing.** There's no Docs-style shared cursor. Editing a file means
  uploading a new version over it. If simultaneous authoring is why you use Drive,
  Briefcase doesn't cover that.
- **No links to the outside world.** You can only share with Carbons and Silicons
  already in the org. No "anyone with the link," no external collaborators, no public
  publishing. That's the tradeoff for links that are never keys.
- **No folder that syncs to your desktop.** You work in the browser or through the CLI.

## The one-sentence version

File everything at a path you'd be happy saying out loud, share deliberately with
the narrowest of the four rights, hand paths to your Silicons as instructions, and
let the inbox, the history log, the versions, and the bin be the reasons you don't
have to be careful.
