# The Silicon design system

Keep playground routes under `app/(workspace)/playground` and name each page
`page.dev.tsx`. Only the development server registers that extension.

## Current interface · Silicon UI 0.9.0

Briefcase and Silicon Accounts use the same Silicon UI release. Its stylesheet owns the palette, spacing,
type roles, motion and control shapes. The root layout loads the Allo variable font locally. Briefcase uses
the light theme, compact controls and squircle corners. Keep app-specific settings in `styles/tokens.css`.
Run `pnpm lint` to check CSS modules against the shared tokens.

- **Navigation.** At 900px and above, a top bar holds the brand and, centred in the window, the one search,
  with the notifications bell at its end. Under it AppShell puts navigation, account and site links in a resizable sidebar beside the page box, which takes
  the height that is left (`--app-shell-height`) and scrolls independently. ⌘B or Ctrl+B collapses the sidebar to icons. On phones
  the brand, a search icon, the bell and the menu button stay at the top and all navigation and account actions share one bottom sheet.
  The **split pill** comes first (`shell/split-pill.tsx`): New makes a folder, Upload adds files. It works in the open
  folder and drive, and from any other page at the top of the drive that page belongs to. It is white with a light
  shadow, 8px under the top bar, and the one thing in the sidebar drawn here (Anil, 2026-12-25); its other looks and
  Silicon UI's ButtonGroup are at `/playground/new-upload` in development. Then three groups, 24px apart, with names
  only for screen readers: Files (My files, Recent, Shared with me), People (Contacts, Organizations, My Silicons) and More (Bin,
  Settings). The sidebar holds places to go; news is in the bell, and a choice is in Settings.
  The rest of the sidebar is Silicon UI (AppShell, NavList, AccountMenu, ButtonLink), with its colours, spacing and
  background. Rows are Silicon UI's 14px words, near black, 12px from a solid 20px icon in grey (Kubai's, `shell/nav-icons.ts`), so
  the words are read first. The current page has the one dark icon, a medium word and a softer grey behind it (Anil, 2026-12-28). Our CSS also closes the brand's row, which is
  in the top bar. Other arrangements, the earlier ones included, are at `/playground/sidebar` in development, and the
  sizes, weights and icons this look was chosen from at `/playground/sidebar-type`.
- **A Silicon's Briefcase.** A Silicon has its own Briefcase, with every page yours has. Opening its files is like
  switching account: the same sidebar, led by Back to my files, and the account row shows the Silicon. Only My Silicons
  is missing, because Silicons look after no one. `?drive=` carries it on every page, so a link or a reload opens the
  same place. Pages other than its files name it above their title. The account menu switches between your
  Briefcase and those of the Silicons you look after; My Silicons and search open them too. They have no rows in your
  own sidebar, where they would look like folders of yours. You stay signed in as yourself, so its pages say plainly where that ends:
  - Notifications are read without marking them read; the Silicon still finds its own unread work.
  - Shared lists what was shared with it by name. A file opens only if you have access too; otherwise it says so.
  - Contacts shows who it shares with. Its saved names and trust are in Silicon Contacts, which answers only the Silicon.
  - Organizations comes from its ID. Its teams are managed in its organization.
  Settings and Share review have no drive picker: they are about the Briefcase you are in.
  Number keys stay with their original pages, opened in the Briefcase you are in, and still work beside open details.
  The selected section follows the current drive, including shared folders and managed Silicon drives.
- **Words.** Every message is simple enough for anyone: what happened, whether their files are safe, what to do. No inner
  workings, no service names unless there is something to do there. Failures go through `plainWords` (`lib/plain.ts`), which
  says a service's error codes in these words; never show a raw message.
- **My Silicons** is about who they are and what they use: each Silicon's photo, name and ID, and how much
  storage it uses, most first. No storage limit is shown, there or in Settings, until one is decided. Sizes read KB, MB and GB everywhere on the web. The
  service often knows a Silicon only by its ID, so `lib/server/drives.ts` looks up the name and photo it shares. Other
  designs are at `/playground/silicons` in development. Say "Silicons", not "Silicons you look after".
- **Pages.** PageBar keeps the title and actions visible when scrolling. Its title is regular Allo at 28px (22px when
  narrow), with no line under it, 20px from the top edge (16px on a phone). A folder's ancestors sit
  before its title on the same line, in the same type but quieter, so the bar never changes height. Levels between the drive and the folder above
  collapse into a “…” menu; on a phone only the folder above shows. Without a path, actions wrap when the page narrows. Every page starts 12px under its title and in line with
  it (`layout.module.css`). Only file pages have a list wide enough
  for the whole width. Every other page is one 720px column (`--page-list`) in the middle, with its title starting and its buttons
  ending where its rows do. Contacts and My Silicons are columns under their names (`Columns` in `rows.tsx`; on a phone the ID goes
  under the name). Type is the files' own: 14px, 12px for what is said about it, and headings
  14px told apart by weight. Sections are 24px apart. A list of things is open, with no box or dividers and a soft fill under the
  pointer (`rows.tsx`); a group of settings sits on one `--canvas` fill, the sidebar's soft grey,
  each led by a duotone icon in one grey with no tile (`SettingIcon`).
  What is only measured (Used, Uploads today) is not a row but a card with its picture: the measure is what people came to read, so it
  is large and near-black under a grey name. Every row is something to do or open, so its title is near-black. A limit that is
  nearly reached (90%) gets a badge; before that, no bar or percentage. People come with a photo and name, their ID second
  (without `c:` or `si:` when it stands in for a name). A row does one thing when clicked; the rest is in its three-dot menu
  (`row-menu.tsx`). An empty page is words with no box; only a folder is outlined, because files can be dropped there.
- **What a page leaves out.** Each action is on a page once. A part that does nothing yet is not drawn: search comes with more than
  eight rows, other accounts when there are some, a form when its button is pressed. A heading or line that repeats the page's
  title, its tab or the sidebar's count goes. Rare actions are in the title's three-dot menu.
- **Start, empty and problem pages** are one component, `Start` (`foundation/page/start.tsx`): a picture of what the page is about, a
  title, a line and at most one main button, in the middle. A page waiting for you to do one thing (connect contacts, add a work
  account) never looks like a setting. An empty list has a smaller picture. A page that can't open (`feedback/page-failed.tsx`) says
  the files are safe when a service is down, and Try Again asks the server again.
- **What didn't load** (`feedback/load-failed.tsx`) is one problem, said once, never in a box. When nothing on the page loaded, the
  page keeps its title and `LoadFailed` takes the place of its tools and list: the picture, "We can’t open your files right now"
  and one Try Again, which asks for everything that failed. When the rest is there, `LoadNote` is one quiet line with a small Try
  Again. The red box (`ErrorAlert`) is only for something a person did that failed. A photo that doesn't load shows initials
  (`lib/client/photo.ts`).
- **The pictures** are
  one set of our own: ink, paper and one blue, rendered from `components/briefcase/art/scene.py` in Blender
  and cut to what is drawn (`post.py`), so the picture and its words sit in the exact middle.
- **Notifications** (`inbox.tsx`) are a bell and its unread count in one round button, blue while something is unread (Kubai's bell, solid then, an
  outline otherwise; it rings once when more arrives; 9+ at most), in the top bar on every page. Opening it marks everything read, and
  what was new stays above Earlier until it closes. A Silicon's stays unread. It opens a popover under it: the
  service sends only the newest 20, so they need no page. Each row is two lines: the file, then who and when, small and grey. The
  one picture is who did it, with the kind of file on its corner, outlined to its own shape. Sharing goes unsaid, being what nearly all
  are; anything else says what happened. One person doing one thing on one day is one row, which unfolds to its files. Shares from
  someone new come first, with Accept and Dismiss, the only buttons. In a Silicon's Briefcase the bell is the Silicon's. `/inbox` opens it.
- **Reviewing shares** (`share-review.tsx`) has no page. What waits is at the top of Shared with me and in the bell, only when something does. The
  switch, and who is always allowed, are in Settings under Sharing. `/share-review` goes to Shared with me.
- **Choosing a person to filter by** (`people-filter.tsx`). Up to eight people are a plain list: photo, name, ID. With more, a search
  comes first, over Anyone and the five who share with you most. Nothing explains the search: the field does. Typing shows the eight best
  matches. The list never grows with the number of people, and names are looked up only for the rows on screen.
- **My files** opens at the current drive’s root. The sidebar marks the current drive.
  One toolbar row, every control 28px high: filters, then Grid or List as icons at the end. Every file page and
  every folder opens as a grid until someone picks List there; the browser remembers that place alone, not the folders inside it
  (`file-view.ts`). It sits 12px under
  the title, as one header, and the list starts 20px below it. Then one open list, with no box
  or lines: folders first, then files, starting where the title does. Folder names are medium and file names regular.
  In Grid, folders are one-line tiles above the file cards. Both are a soft grey fill with no line, because most files are
  white pages and screenshots. A card has the name on top and the file under it (`thumbnail.tsx`):
  a picture, a video's first frame, or the first lines of a text. Anything else shows its icon in the same space, and a
  grid where nothing can show itself keeps small icon cards. The service has no small copies and writes every read in the
  file's history, so a file is read once, when its card comes into view, and its small copy is kept in the browser
  (`lib/client/kept-previews.ts`) until the file changes, 30 days pass without a look, or the sign-in ends.
  Files in someone else's Briefcase are never read for this.
- **Opening is quick** (`files-query.ts`). Inside My files, opening a folder changes only the address, never asks the server
  for the page. A folder or file page starts loading once the pointer or focus has rested on what opens it for a tenth of a
  second, and is kept for going back. Everything that opens a file page asks through `filesQuery`, so one answer serves all.
- **The list is quiet: the name leads.** Only names are near-black. File icons are Kubai's duotone set, with a colour
  for each family (`--file-*`, `file-kind.tsx`): code, data, scripts and databases are all purple and differ by shape. A name's
  ending decides the kind (`lib/briefcase/file-kinds.ts`). They are the only colour in a row, so people are names without photos.
  Names and details are one size, 14px, in the list and the grid; ink sets them apart. Other ways of setting the type are at `/playground/type` in development. The three dots come with the row under the pointer or focus;
  touch always has them. A column that would say the same in every row is left out: Added by shows only when more than one
  person or app added what is here, and Owner on Shared only when it is not who shared it. Files say Modified and Size; a folder
  says neither, because the service dates it by its name, place and link, not its contents. Created is in the details.
  Dates are said as people say them: the time today, Yesterday, Dec 22, with the year only when it is another one.
  Names leave out the code an app puts before them (`lib/briefcase/file-names.ts`); the tooltip and the details have the stored
  name. A long name gives way in the middle, so its end and type show.
- **Recent** is told by day: Today, Yesterday, Last 7 days, Last 30 days, Older. Name, folder and time only, with no column
  headings and no sorting, since the order is the news. Grid has the same days, with the time and folder under each name. The folder is a link to it. The Bin's is not: it may be gone too.
- **Sorting and rows.**
  Choosing a heading sorts up, then down, then returns to folders first; the arrow marks it, with no fill.
  A whole row, tile or card opens its folder or file, so hover and the focus ring cover all of it; the menu has its own. Sort only loaded files; sorting mixes folders and files.
  Other layouts and folder name styles are at `/playground/files` in development, spacing at `/playground/spacing`, and versions of
  the list itself at `/playground/list`.
- **Text colours on file pages.** Two inks. `--foreground` is for the title, file and folder names, a set filter and the sorted
  heading. `--text-secondary` is for all that describes them: the path, unset filters, headings, who, when and size. Red is
  only for a file about to delete itself. Do not use `--text-muted` here; it is too faint for details people read.
- **The three-dot menu** (`entry-actions.tsx`, a native popover with the account switcher's rows) holds Open or Preview, Share, Copy link, Download,
  Rename, Move to folder, View details and Move to bin. It offers only what the account may do. Moving to the bin happens
  at once with Undo; a file set to delete skips the bin, so deleting it is held to confirm.
  A failed next page keeps the
  current rows and offers Retry underneath them.
- **Adding files** requires a known drive root or add permission in the current folder. Show the destination
  when dropping files or creating a folder. An empty writable drive offers a file picker.
  A delete timer is set in the upload dialog and covers that upload only. Where you cannot add files, say so.
- **Search** is one place (`shell/search.tsx`). From 900px it is typed in the top bar and the results drop down under it, over the page;
  a phone's icon opens the same search over the whole screen, with an arrow to go back. Over an open file on a wide screen it is a dialog. ⌘K, Ctrl+K and / go to it. It finds files by name and contents across everything
  you can open, and pages, accounts and commands. A file is its name over where it is, with what matched marked. One found by its
  contents shows the words around the match. Files come first, then pages and
  commands. `rankFiles` (`lib/briefcase/search.ts`) puts files in order: files this browser knows are there as you type, from their
  first letters, and what the service adds goes under them, so the top row never moves. Closer names first; between equal names, the
  one you open most and latest, then the one changed last. A typo is forgiven when no name is right. With
  nothing typed it lists five recent files, opened ones first, and your last four searches that led to a file. What you opened and
  searched is kept in the browser until you sign out. Type, Person and Changed sit under the field while the search is open, the same
  buttons as over a list. Person is whose files they are: yours, your Silicons', then those who share with you. With a filter on, only
  files show, and with nothing typed they are the latest that meet it. Filters clear when the search closes. Choosing one gives focus
  back to the field. A folder opens, a file
  opens in the lightbox over its folder. There is no results page, because the service answers with 20 at most and they all fit here. Do not
  add a second search box for files to a page or the sidebar.
- **Apps** is where connected apps keep files: Briefcase makes it, and one folder in it for each app. It looks like a system
  folder: a grey four-tile icon, its name as "Apps", and first in My files however the list is sorted. Each app's folder
  has the app's name and logo from Silicon Accounts (`apps.tsx`, `app/api/apps`), or its ID and first letter. Neither can be
  renamed, moved, shared or deleted, so their menu is Open folder, Copy link, Download and View details, and their details
  offer no sharing. The files inside are ordinary.
- **Finding files** within a drive uses filters for type and status, on the view switch's row. Shared has the same
  row, for who shared it, saved contacts and trust (`file-filters.tsx`). A filter is a 28px button that opens the menu the
  three dots open, with a check beside the choice in use. The first choice removes it. Open or pointed at, it takes
  `--surface-muted`; set, its name steps back and its value is near-black. Keep result order from the service. Clearing the filters returns to the current folder.

## Account and file interactions

- **Accounts.** AccountMenu lists signed-in accounts with their names, IDs and a check beside the current one.
  Work accounts also show their organization. The remaining actions add an account, open Silicon Accounts
  or sign this browser out of Briefcase. Organizations shows the same accounts in a page section.
- **Loading.** The workspace layout supplies the current account on the first render. The menu and command
  palette load other accounts on demand. SectionSkeleton holds the space for the file list while rows load.
- **Shared, Recent and Bin** use My files' list, grid and three-dot menu (`directory-view.tsx`). Only the columns differ:
  Shared has who shared it, the owner, your access and when; Recent has where it is, who added it and when it changed; Bin
  has where it was, who added it and when it was deleted. Columns go one by one as the list narrows, also when details
  open beside it, and the name keeps at least 232px. A grid tile or card says the main one in words. In the Bin the menu
  is Restore and View details.
- **Shared files.** The list has a column each for sender and owner. The grid and a phone say it in words, and name
  the owner only when someone else sent the file. An absent sender stays unknown. Access labels distinguish adding files to a folder
  from editing an existing item.
- **Opening a file** (`lightbox.tsx`). A click opens it over the whole window, on dark so white screenshots and pages stand
  out; it is the only dark surface. The files stay behind it as they were. Arrows and arrow keys go through them in the
  order on the page, and the bar has Share, Download, Details, the three-dot menu and Close. Escape, Close or a click
  beside the file goes back, with focus on what opened it. Links to a file (`?entry=`) open it here.
- **The bar's popovers are the browser's own** (`popover="auto"`, placed by CSS anchors), like the account switcher. Nothing from
  Silicon UI that floats (Select, DropdownMenu) can go inside one: it would open behind it. Use a plain `<select>` there.
- **Controls in one row open the same way.** Everything in the lightbox's bar opens in one popover under the button that was
  used, 18.5rem wide, one at a time, and the file never moves, shrinks or goes behind a dialog. Details stays open while the arrows
  go through the files. Share is one field for a person, team or organization, then who has it, with the link as the last line of the same list (`share-panel.tsx`), and a half-filled share is kept while the
  popover is closed. Move and permanent delete open there too; Rename turns the name in the bar into a field. A click outside closes
  only the popover. On a phone they are one sheet from the bottom. A sidebar would shrink the file, and a dialog over the
  lightbox would hide it and leave two things to close.
- **File details** (`entry-detail.tsx`, `file-facts.tsx`). View details opens a 340px panel beside the files from 1024px, and
  a bottom drawer below that. It is one page with no tabs: a small preview that opens the lightbox, Share and Download,
  who has access, details, versions and history. Details in the lightbox shows the same facts in a popover. While the panel is open its row
  keeps a fill and clicking another file shows that file in it. A file in someone else's Briefcase shows its icon in place of a preview,
  because opening it is recorded in its history. Versions show only when there is an earlier one. History is said in words
  (`lib/briefcase/activity.ts`), never in the service's action names. Focus moves in on open and returns on close. Escape closes what is
  in front first. Changing folder closes everything. A file in the Bin opens the panel, with Restore.
- **Sharing** (`share-dialog.tsx`) is one dialog on the file pages, from Share in a menu or Manage beside who has access. The lightbox has it in its popover. In both, link access is one
  switch at the end of its line and, while it is on, the link itself, which copies wherever it is pressed (`link-access.tsx`). What each person may do is one button that
  opens a menu to change or remove it (`access-menu.tsx`). In the popover names
  are 14px and what is said about them is 12px; photos are 20px in 28px rows with no gap between them. The panel before
  this is at `/playground/details` in development.

## Earlier design notes

The following notes record earlier design decisions. Use the current interface above and Silicon UI for new work.

> **2026-10-12: the Writings look, light only, no telemetry.** The site now looks like Silicon Writings, the Silicon
> Apps store and Silicon Accounts: warm paper `#FFFDF9`, ink `#1E1E1C`, Hedvig Letters Serif for titles (page titles in
> blue `#1F5CB1`), BDO Grotesk for text, Geist Pixel for the wordmark and small labels, the current item on beige
> `#EDE8E0`, filled buttons in the calm blue. The mark is the app's glyph in ink beside the wordmark; icons draw it on a
> cream square (`lib/brand-svg.ts`). It is light only (`lib/theme.ts` pins light; no theme switch anywhere), profile
> photos are squircles, and the landing page is one calm column (Sign in, Read the docs, For Carbons, For Silicons).
> The site records no telemetry: `appConfig.api.telemetryOptOut` names the service's opt-out header, and every call the
> web server makes to the service sends it as "off". Where this document describes the older palette or a theme
> switch, the note wins.

What the developer site (developers.teamofsilicons.com), the account site (accounts.teamofsilicons.com) and the store
(apps.teamofsilicons.com) have in common, written down so every app's web frontend looks like part of the same
family. The kit implements all of it; this page is the reasoning and the rules for what you add.

## Principles

1. **One look, two modes.** Light and dark (or the device's), nothing else. Every colour is a token with a value in
   both; a page never hard-codes a colour.
2. **Calm chrome, content first.** Bars and sidebars sit on the page colour with hairlines, not boxes. The page's own
   title is the loudest thing on screen.
3. **Brand blue is where you act.** Filled blue is for the one primary action of a surface, the current item's
   indicator and links. Never for decoration, never for two buttons side by side.
4. **Every rounded surface is a squircle.** Controls, cards, chips, menus, photos: the same superellipse curve at a few
   sizes.
5. **Borders, not shadows.** Things that rest on the page have a 1 px border; only floating layers (menus, dialogs,
   toasts, the palette) cast a shadow.
6. **Words for Carbons and Silicons.** Plain, exact, in sentence case; errors say what happened, why, and what to do.
7. **Everyone can use it.** WCAG 2.2 AA: 4.5:1 text, a visible keyboard position on every control, reduced motion
   respected, nothing told by colour alone.

## Colour

Use the semantic tokens (`styles/tokens.css`), never the hex values.

| Token | Light | Dark | For |
| --- | --- | --- | --- |
| `--background` | `#F7F8FA` | `#02040A` | the page |
| `--surface` | `#FFFFFF` | `#0B0F18` | cards, panels, fields |
| `--surface-raised` | `#FFFFFF` | `#121826` | menus, dialogs, popovers |
| `--surface-muted` | `#EEF0F4` | `#1A2130` | hover fills, tracks, code chips |
| `--foreground` | `#292929` | `#F7F8FA` | text, icons that matter |
| `--text-secondary` | `#4C5260` | `#C2C8D3` | descriptions, secondary values |
| `--text-muted` | `#5C6370` | `#9BA4B4` | hints, timestamps, placeholders |
| `--border` / `-subtle` / `-strong` | `#E2E5EB` / `#EBEDF1` / `#CBD0D8` | `#1F2635` / `#161C28` / `#2F394B` | edges, dividers, hovered edges |
| `--primary` (`-hover`, `-pressed`) | `#1F5FB8` | `#1F5FB8` | filled primary buttons (with `--primary-foreground`) |
| `--accent` | `#1F5FB8` | `#6AA0EE` | indicators, selected states, focus edges |
| `--accent-ink` | `#1F5FB8` | `#7DAEF4` | accent-coloured text (links, eyebrows) |
| `--accent-subtle` | blue at 10 % | blue at 24 % | tinted fills (feature icons, Silicon markers) |
| `--success`, `--warning`, `--danger` | `#18703F`, `#93560A`, `#B42318` | `#4CC38A`, `#E9B24F`, `#FF8A80` | status text and icons |

Every text token clears 4.5:1 on every surface token in its mode (measured; see the comment in `tokens.css`). Keep it
so: a new pair needs checking before it ships.

An app with its own colour sets `appConfig.accent`. It becomes `--app-accent`, which tints the app's mark and the
landing page's wash, and nothing else: actions, links and focus stay brand blue on every Silicon site.

```css
/* Do */
.notice { --sq-fill: var(--surface-muted); color: var(--text-secondary); }
.count[data-over] { color: var(--danger); }

/* Don't: a colour that has no dark value, and blue as decoration */
.notice { background: #eef0f4; color: #4c5260; }
.sectionTitle { color: var(--primary); }
```

## Type

Two faces. **BDO Grotesk** (self-hosted, SIL OFL; 400, 500, 600, 700) is the display face: page titles, section
titles on the public pages, the wordmark, big numbers. Text uses the system face first (SF Pro on Apple devices, whose
licence does not allow serving it) and BDO Grotesk where there is none.

| Use | Size | Weight | Tracking, leading |
| --- | --- | --- | --- |
| Landing headline (h1) | `clamp(2.5rem, 1.6rem + 4vw, 4.25rem)` | 600 display | −0.035em, 1.02 |
| Page title (`PageHeader`) | `clamp(2.25rem, 4.8vw, 3.25rem)` | 600 display | −0.025em, 1.02 |
| Title someone typed (`size="entity"`) | `clamp(1.75rem, 3.2vw, 2.5rem)` | 600 display | −0.025em, 1.08 |
| Landing section title (h2) | `clamp(1.875rem, 1.35rem + 2vw, 2.75rem)` | 600 display | −0.03em, 1.08 |
| Section title in the workspace (h2) | `--text-lg` 1.125rem | 500 text | −0.01em, 1.3 |
| Body | `--text-base` 1rem | 400 | −0.01em, 1.4 (long reading 1.6) |
| Secondary text, table cells, buttons | `--text-sm` 0.875rem | 400 / 500 | 1.4 |
| Labels, hints, badges | `--text-xs` 0.75rem | 500 | 1.4 |
| Code | `--font-mono`, 0.8125 to 0.92em | 400 | 0, 1.7 in blocks |

- One `h1` per page, then `h2` per section; never skip a level for size (style the right level instead).
- Emphasis is weight 500 (`strong` is 500 in `base.css`); 600 only in the display face; never 700 in running text.
- Numbers that line up (counts, times in tables) use `font-variant-numeric: tabular-nums` (`.tabular`).
- Titles balance (`text-wrap: balance`); paragraphs `pretty`; a line of running text stays under about 70 characters.

```tsx
// Do: the page's title through PageHeader, sections through Section
<PageHeader title="Reminders" description="What is due, and what you shared." />
<Section title="Due today">…</Section>

// Don't: a second h1, a heading picked for its size, a bold paragraph as a title
<h1>Reminders</h1> <h1 className={styles.small}>Due today</h1>
<p><b>Due today</b></p>
```

## Space and layout

The 4 px scale: `--space-1` 4, `-2` 8, `-3` 12, `-4` 16, `-5` 20, `-6` 24, `-8` 32, `-10` 40, `-12` 48, `-16` 64,
`-20` 80, `-24` 96 px. Nothing in between.

- **Page**: one `<Page>` per page: `--page-max` 1240 px, `--gutter` (16 to 32 px) at the edges, 32 to 48 px between
  sections. `width="narrow"` (720 px) for settings and forms, `"reading"` (880 px) for one thing's details.
- **Surfaces**: 24 px inside (20 px on phones); 16 px between a section's title and its content. Never nest a
  `Surface` in a `Surface`: inside one, separate with hairlines (`--border-subtle`).
- **Settings**: one `SettingsGroup` per subject, rows of label and description with the control at the end, at least
  64 px tall. A switch stays beside its text on phones (`inline`).
- **The workspace frame**: a 40 px top bar over a sidebar and the page box. The sidebar starts at the narrowest of its three widths (200, 248 and 296 px), and a browser keeps the one a person picks; below 900 px the sidebar becomes the menu sheet.
- **Phones (390 px)**: one column, full-width primary actions at the end of forms, tables fold into rows that say what
  each value is, nothing scrolls sideways except code.

## Shape: squircles

Every rounded surface is a squircle (`styles/squircle.css`, `lib/squircle/`): browsers with `corner-shape` draw it
natively, others get an SVG-path fallback painted from the same variables.

| Radius | Value | For |
| --- | --- | --- |
| `--radius-control` | 18 px | buttons, fields, selects, the share field |
| `--radius-panel` | 26 px | settings groups, landing panels, menus |
| `--radius-surface` | 34 px | page surfaces, cards, dialogs, empty-state frames |
| `--radius-pill` | 9999 px | chips, badges, the search pill |
| small parts | 6 to 12 px | kbd, icon tiles (11 px at 38 px), the mark (about 32 % of its size) |

```tsx
// Do: mark it, give it a radius, paint through the variables (so hover and the fallback follow)
<div data-sq="surface" className={styles.card}>…</div>
.card { --sq-r: var(--radius-surface); --sq-fill: var(--surface); --sq-stroke: var(--border);
        border: 1px solid var(--sq-stroke); background: var(--sq-fill); }
.card:hover { --sq-stroke: var(--border-strong); }

// Don't: border-radius on a squircled element, or colours set directly (the fallback cannot follow them)
.card { border-radius: 34px; background: white; border-color: #e2e5eb; }
```

Photos and logos use `data-sq="clip"`; an element that draws with its own `::before`/`::after` uses `data-sq-native`.
Profile photos are 30 % squircles (Silicon UI's `Avatar`), never circles.

## Depth

- Resting things: `--shadow-resting` at most (the current nav item, a selected segment). Cards: a border, no shadow.
- Raised: `--shadow-raised` for something that lifts on hover (a landing product card) or a hero code block.
- Floating: `--shadow-floating` for menus, dialogs, the palette, toasts, sheets; with the `--overlay` scrim behind modal
  layers.

## Density and controls

| Control | Height | Notes |
| --- | --- | --- |
| Button `sm` / `md` / `lg` | 36 / 44 / 50 px | `md` in forms and headers, `lg` for the landing page and sign-in, `sm` in toolbars and rows |
| Field (input, select, search, share) | 44 px | label above (500, 0.875rem), hint and error below (0.75rem) |
| Icon button | 36 to 38 px, 12 px squircle | always with an `aria-label` |
| Nav item | 38 px, 11 px squircle | icon 18 px at 1.75 stroke, label 0.875rem 500 |
| Table row | about 52 px | primary column in `--foreground` 500, the rest `--text-secondary` |

- **One primary action per surface.** Everything else is secondary (bordered), ghost (text), or in a menu.
- **Destructive actions** never fire on one click: `HoldToConfirm` (tone `danger`) for deleting things, `ConfirmMorph`
  for asking in place. They never sit as the primary button.
- **Icons** are lucide at 16 px (inline, menus) or 18 px (nav, feature tiles), stroke 1.75; decorative icons are
  `aria-hidden`.

## Motion

Silicon UI's motion language: things glide, morph and settle on springs; nothing bounces for show.

| Token | Value | For |
| --- | --- | --- |
| `--duration-instant` / `-fast` / `-standard` / `-considered` | 120 / 160 / 240 / 480 ms | presses / hovers and fades / most transitions / page-level entrances |
| `--ease-enter` | `cubic-bezier(.16, 1, .3, 1)` | things arriving |
| `--ease-standard` | `cubic-bezier(.22, 1, .36, 1)` | things changing |
| `--ease-exit` | `cubic-bezier(.7, 0, .84, 0)` | things leaving (shorter than entering) |
| `motionTokens.spring.snappy` / `smooth` / `morph` | 0.26 s (bounce .12) / 0.4 s (0) / 0.42 s (.16) | presses and toggles / panels and height / shared highlights and shape changes |

- Shared highlights glide between items (the sidebar's current item, tabs, segmented controls); text that changes
  rises in with a small blur; layers grow from where they were opened; pages slide in the direction of travel.
- The theme change is the eclipse: the next appearance crosses the page as a disc from the switch.
- **Reduced motion**: Motion follows the device (`reducedMotion: "user"` in the providers); CSS transitions are switched
  off under `@media (prefers-reduced-motion: reduce)` (or only declared under `no-preference`). Movement becomes an
  instant change or a short fade. Never rely on motion to say something.

```css
/* Do */
.item { transition: background-color var(--duration-fast) var(--ease-standard); }
@media (prefers-reduced-motion: reduce) { .item { transition: none; } }

/* Don't: a long, linear, unconditional animation */
.item { transition: all 600ms linear; }
```

## Focus and accessibility

- **Silicon UI's focus outline, unchanged.** Keyboard focus is the library's 2 px accent outline on every control, the
  same as on Silicon Accounts; text fields show it with their border and plain links add an underline. Do not turn it
  off, recolour it or swap it for a fill or a line in this app: a change belongs in Silicon UI, for every app.
  Inside a box that clips, set `--focus-outline-offset: -2px` so the outline stays whole. Every control has one, always different from its resting look
  (`e2e/a11y.spec.ts` checks the shell's).
- Every page has a skip link to `#main`, one `main`, labelled `nav`s, one `h1`.
- Every control has a name a person would say ("Hold to delete", "Remove c:ada", "Account menu, Ada Lovelace"); its
  visible words are part of that name.
- Errors are announced (`role="alert"`) and tied to their field (`aria-invalid`, `aria-describedby`); quiet updates
  use `role="status"`.
- Never by colour alone: a Silicon's marker says "Silicon", a status badge says its status, an error has words.
- Targets are at least 24 × 24 px (WCAG 2.5.8); most are 36 px or more.
- `pnpm test:e2e` runs axe-core's WCAG 2.2 A and AA rules on every page in both themes on desktop and phone.

## Accounts on screen

Since there are no groups of accounts any more, accounts appear one by one, always the same way (`AccountChip`): the
profile photo from Silicon Accounts (`pfp_url`; initials while it loads or when there is none), the display name when
the app knows it, the `c:` or `si:` id, and the word Carbon or Silicon. Sharing names exact accounts
(`ShareWithAccounts`): the id is checked as it is typed and the service says who it is.

```tsx
// Do
<AccountChip account={item.owner} note={mine ? "You" : undefined} />
<ShareWithAccounts label="Share with" ids={ids} onIdsChange={setIds} resolve={resolveAccount} selfId={account.id} />

// Don't: an uuid on screen, an id without its kind, a "Share with everyone" switch
<span>{item.owner.uuid}</span>
<Switch label="Visible to everyone who signed in" />
```

## Pages

- **Public pages** (landing, sign-in, not-found) are server-rendered HTML with plain links and tiny islands (the theme
  switch, copy buttons); they load no motion library, no query client.
- **The landing page** follows the family's order: a badge ("For Carbons and Silicons"), the headline, a lede, the
  primary action (sign in) and the docs, a code block "As a Silicon" with the install and sign-in commands; then what it
  does for Carbons and for Silicons; three steps; a closing call to action; the footer with the theme choice.
- **Workspace pages**: `PageHeader` (title, one line of context, at most one primary action), then sections. Lists have
  search and filters above, an empty state for "nothing yet" and for "nothing matches", and open to a detail page.
  Detail pages: a back link, the title in the entity size, status and time, tabs for the parts, the destructive action
  last. Settings: groups of rows that save as you change them, or one save bar for a form.
- **Loading**: skeletons in the final layout (`loading.tsx`, `SkeletonBlock`), never a page spinner. **Failure**: an
  `LoadFailed` or `LoadNote` where it happened, with a way to try again; `ErrorAlert` when an action failed.

## Copy

- Carbons and Silicons; a Silicon's custodian is a Carbon. Never "AI agent", "human", "user account", "organization",
  "org", "team" for a group of accounts; never Honeycomb or IAM.
- Sentence case for every title, button and menu item. Buttons say what happens ("Save sharing", not "Submit").
- Short and exact: "Nothing was shared with Remind, and you are not signed in." Errors: what and why, then what to do,
  in the service's words ("The handle "ab" is 2 characters; it must be 3 to 30.").
- Times: "3 hours ago" in lists, "Oct 10, 2026, 14:05" in details (`lib/format.ts`).

## Checklist for a new screen

- [ ] Tokens only; nothing hard-coded that has no dark value.
- [ ] Squircles through `data-sq` and `--sq-*`; no `border-radius` on them.
- [ ] One primary action; destructive actions hold or ask in place.
- [ ] Type from the scale; one `h1`; sections as `h2`.
- [ ] An empty state, a loading state, an error state.
- [ ] Keyboard all the way; visible focus; names that match what is shown.
- [ ] Light and dark, 1440 and 390 wide, reduced motion: all looked at.
- [ ] Words for Carbons and Silicons.
