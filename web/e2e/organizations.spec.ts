import { test, expect, type Page } from "@playwright/test";
import { seal } from "../lib/server/seal";
const secret = "briefcase-organizations-local-ui-test-secret-0000000000000000";
const fixture = "http://127.0.0.1:4191";
/** Opens the phone's menu once the page answers taps: right after a load, the button shows before React has taken over. */
async function openSections(page: Page) {
  const button = page.getByRole("button", { name: "Briefcase sections" });
  await expect.poll(() => button.evaluate(element => Object.keys(element).some(key => key.startsWith("__reactProps")))).toBe(true);
  await button.click();
  return page.getByRole("dialog", { name: "Briefcase sections" });
}
test.beforeEach(async ({ context, request }) => {
  await request.post(fixture + "/__reset");
  await context.addCookies([{ name: "briefcase_session", url: "http://127.0.0.1:4190", httpOnly: true, sameSite: "Lax", value: seal({ v: 1, accounts: fixture, at: "local-ui-access", rt: "local-ui-refresh", ae: Date.now() + 3_600_000, re: Date.now() + 7_200_000, scope: "email", acct: { uuid: "10000000-0000-4000-8000-000000000001", id: "c:ada.example", kind: "carbon", display_name: "Ada Lovelace", pfp_url: null, custodian: null } }, "session", secret) }]);
});

test("manage teams, team admins and organization admins within Briefcase", async ({ page, request }) => {
  await page.goto("/organizations/example");
  await expect(page.getByRole("heading", { name: "Example Studio" })).toBeVisible();
  const grace = page.getByRole("button", { name: "Actions for Grace Hopper", exact: true });
  await grace.click();
  await page.getByRole("button", { name: "Make admin", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Grace Hopper" })).toContainText("Admin");
  await grace.click();
  await expect(page.getByRole("button", { name: "Remove as admin", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.screenshot({ path: "test-results/organizations-admin.png", fullPage: true });
  await page.getByRole("tab", { name: "Teams", exact: true }).click();
  await page.getByRole("button", { name: "Create a Team", exact: true }).click();
  await page.getByLabel("Team name", { exact: true }).fill("Engineering");
  await page.getByLabel("Description", { exact: true }).fill("Build together");
  await page.getByRole("button", { name: "Create Team", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Engineering/ })).toBeVisible();
  await page.getByRole("button", { name: /^Design/ }).click();
  await page.getByRole("combobox", { name: "Add an organization member" }).click();
  await page.getByRole("option", { name: /Grace Hopper/ }).click();
  await page.getByRole("button", { name: "Add to Team", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("Grace Hopper", { exact: true })).toBeVisible();
  await grace.click();
  await page.getByRole("button", { name: "Make team admin", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("Team admin", { exact: true })).toHaveCount(2);
  const requests = await (await request.get(fixture + "/__requests")).json();
  expect(requests.map((r: { body: { action: string } }) => r.body.action)).toEqual(["admin_set", "team_create", "team_member_add", "team_admin_set"]);
  expect(requests.every((r: { key: string }) => r.key?.length > 10)).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "test-results/team-management-mobile.png" });
});

test("share a folder with a particular team and the whole organization", async ({ page, request }) => {
  await page.goto("/files?entry=10000000-0000-4000-8000-000000000004");
  await page.getByRole("dialog").getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("button", { name: "Team", exact: true }).click();
  await page.getByRole("combobox", { name: "Team", exact: true }).click();
  await page.getByRole("option", { name: "Design · example", exact: true }).click();
  await page.getByRole("button", { name: "Share with Team", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Remove access for / })).toHaveCount(1);
  await expect(page.getByRole("dialog").getByText("Design", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Organization", exact: true }).click();
  await page.getByRole("combobox", { name: "Organization", exact: true }).click();
  await page.getByRole("option", { name: "Example Studio", exact: true }).click();
  await page.getByRole("button", { name: "Share with Organization", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Remove access for / })).toHaveCount(2);
  await expect(page.getByRole("dialog").getByRole("region", { name: "People with access" }).getByRole("listitem").filter({ hasText: "Example Studio" })).toBeVisible();
  const requests = await (await request.get(fixture + "/__requests")).json();
  expect(requests.map((r: { body: { principal: { type: string } } }) => r.body.principal.type)).toEqual(["team", "organization"]);
  await page.screenshot({ path: "test-results/team-sharing.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(requests[0].body.inherit).toBe(true);
  expect(requests[0].body.principal.id).toBe("example/10000000-0000-4000-8000-000000000003");
});

test("personal accounts and service outages have actionable states", async ({ page, request }) => {
  await request.post(fixture + "/__mode", { data: { mode: "personal" } });
  await page.goto("/organizations");
  await expect(page.getByText("This is your personal account.")).toBeVisible();
  // One way to add an account, and no list when there is no other account to switch to.
  await expect(page.getByRole("button", { name: "Add Work Account", exact: true })).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Your other accounts" })).toHaveCount(0);
  await request.post(fixture + "/__mode", { data: { mode: "outage" } });
  await page.reload();
  await expect(page.getByRole("button", { name: "Try Again", exact: true })).toBeVisible();
});

test("while Briefcase is down each page keeps its title and says so once", async ({ page, request }) => {
  test.setTimeout(60_000);
  await request.post(fixture + "/__mode", { data: { mode: "down" } });
  for (const [address, title, problem] of [
    ["/files", "My files", "We can’t open your files right now"],
    ["/shared", "Shared with me", "We can’t open what’s shared with you right now"],
    ["/contacts", "Contacts", "We can’t open your contacts right now"],
    ["/organizations", "Organizations", "We can’t open your organizations right now"],
    ["/settings", "Settings", "We can’t open your settings right now"],
    ["/silicons", "My Silicons", "We can’t open your Silicons right now"],
  ]) {
    await page.goto(address);
    const main = page.locator("#main");
    await expect(main.getByRole("heading", { level: 2, name: problem })).toBeVisible();
    await expect(main.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expect(main.getByRole("button")).toHaveText(["Try Again"]);
  }
  // Try Again asks the server again where the server drew the page, and asks for the files where the browser did.
  await request.post(fixture + "/__reset");
  await page.getByRole("button", { name: "Try Again", exact: true }).click();
  await expect(page.getByRole("heading", { name: "No Silicons yet" })).toBeVisible();
  await request.post(fixture + "/__mode", { data: { mode: "down" } });
  await page.goto("/files");
  await expect(page.getByRole("heading", { name: "We can’t open your files right now" })).toBeVisible();
  await request.post(fixture + "/__reset");
  await page.getByRole("button", { name: "Try Again", exact: true }).click();
  await expect(page.locator("#main [data-entry]").first()).toBeVisible();
  await expect(page.getByRole("group", { name: "Drive filters" })).toBeVisible();
});

test("files already on the page stay when they can’t be updated, and a photo that doesn’t load shows initials", async ({ page }) => {
  await page.context().addCookies([{ name: "briefcase_session", url: "http://127.0.0.1:4190", httpOnly: true, sameSite: "Lax", value: seal({ v: 1, accounts: fixture, at: "local-ui-access", rt: "local-ui-photo", ae: Date.now() + 3_600_000, re: Date.now() + 7_200_000, scope: "email", acct: { uuid: "10000000-0000-4000-8000-000000000001", id: "c:ada.example", kind: "carbon", display_name: "Ada Lovelace", pfp_url: "https://iris.teamofsilicons.com/gone.png", custodian: null } }, "session", secret) }]);
  await page.route("https://iris.teamofsilicons.com/**", route => route.fulfill({ status: 404 }));
  let down = false;
  await page.route(/\/api\/v1\/entries(\?|$)/, route => route.request().method() === "POST" ? route.fulfill({ status: 201, json: {} }) : down ? route.fulfill({ status: 503, json: { error: { code: "maintenance", message: "Moving." } } }) : route.continue());
  await page.goto("/files");
  const account = page.getByRole("button", { name: "Account menu for Ada Lovelace" });
  await expect(account).toContainText("AL");
  await expect(account.locator("img")).toHaveCount(0);
  const files = page.locator("#main [data-entry]");
  await expect(files.first()).toBeVisible();
  // Making a folder asks for the list again.
  await page.goto("/files?action=new-folder");
  await page.getByLabel("Folder name").fill("Notes");
  down = true;
  await page.getByRole("button", { name: "Create Folder" }).click();
  await expect(page.locator("#main").getByText("We can’t load the latest files right now.")).toBeVisible();
  await expect(files.first()).toBeVisible();
  await expect(page.locator("#main").getByRole("button", { name: "Try Again" })).toHaveCount(1);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
});

test("a page that can’t open says who isn’t answering, and Try Again brings it back", async ({ page, request }) => {
  const signIn = (expires: number) => page.context().addCookies([{ name: "briefcase_session", url: "http://127.0.0.1:4190", httpOnly: true, sameSite: "Lax", value: seal({ v: 1, accounts: fixture, at: "local-ui-access", rt: `local-ui-${expires}`, ae: expires, re: Date.now() + 7_200_000, scope: "email", acct: { uuid: "10000000-0000-4000-8000-000000000001", id: "c:ada.example", kind: "carbon", display_name: "Ada Lovelace", pfp_url: null, custodian: null } }, "session", secret) }]);
  await request.post(fixture + "/__mode", { data: { mode: "accounts-outage" } });
  await signIn(Date.now() - 1000);
  await page.goto("/files");
  await expect(page.getByRole("heading", { level: 1, name: "We can’t open your files right now" })).toBeVisible();
  // In the exact middle of the page, from the top of the picture to the bottom of the button.
  const off = () => page.evaluate(() => {
    const picture = document.querySelector("main img")!.getBoundingClientRect(), button = document.querySelector("main button")!.getBoundingClientRect();
    return Math.abs((picture.top + button.bottom) / 2 - window.innerHeight / 2);
  });
  await expect.poll(off).toBeLessThanOrEqual(1);
  await request.post(fixture + "/__reset");
  await signIn(Date.now() + 3_600_000);
  await page.getByRole("button", { name: "Try Again", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "My files" })).toBeVisible();

  // Signed out, an address nobody has.
  await page.context().clearCookies();
  await page.goto("/nothing-here");
  await expect(page.getByRole("heading", { level: 1, name: "This page doesn’t exist" })).toBeVisible();
});

test("ordinary members cannot see admin controls; mobile layout stays within viewport", async ({ page, request }) => {
  await request.post(fixture + "/__mode", { data: { mode: "member" } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/organizations/example");
  await expect(page.getByRole("region", { name: "Members" }).getByRole("listitem")).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^Actions for / })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Invite" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/organizations-mobile.png", fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: "test-results/organizations-desktop.png", fullPage: true });
});

test("My files lists folders, then files, in one sortable table and opens the selected folder", async ({ page }) => {
  const org_id = "10000000-0000-4000-8000-000000000001";
  const folder = {
    id: "10000000-0000-4000-8000-000000000004", org_id, parent_id: "10000000-0000-4000-8000-000000000005",
    type: "folder", name: "Design", path: "Design", created_at: "2026-11-30T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", effective_access: ["read", "write"], owner: null as { type: string; id: string } | null,
  };
  const file = { ...folder, type: "file", content_type: "text/plain", owner: { type: "carbon", id: org_id } };
  const items = [
    { ...file, id: "notes", name: "Notes.txt", path: "Notes.txt", size: 20, owner: { type: "carbon", id: "10000000-0000-4000-8000-000000000002" } },
    folder,
    { ...file, id: "brief", name: "Brief.txt", path: "Brief.txt", size: 1024 },
  ];
  await page.route("**/api/v1/entries*", route => {
    const path = new URL(route.request().url()).searchParams.get("path");
    return route.fulfill({ json: { items: path ? [] : items, next_cursor: null } });
  });
  await page.route("**/api/v1/paths/**", route => route.fulfill({ json: folder }));
  await page.goto("/files");
  await expect(page.getByRole("heading", { level: 1, name: "My files" })).toBeVisible();
  // My files is in the sidebar once: a row, and the current page.
  await expect(page.getByRole("complementary").getByText("My files")).toHaveCount(1);
  // It opens as a grid; the list is a click away.
  await expect(page.getByRole("list", { name: "Files in this folder: files" })).toBeVisible();
  await page.getByRole("button", { name: "List", exact: true }).click();
  const table = page.getByRole("table", { name: "Files in this folder" });
  await expect(table.locator("tbody tr")).toContainText(["Design", "Brief.txt", "Notes.txt"]);
  // The filters and the view share one row, and the list starts where the title does.
  const [filters, view, row, title] = await Promise.all([page.getByRole("group", { name: "Drive filters" }), page.getByRole("button", { name: "Grid", exact: true }), table.getByRole("button", { name: /^Design/ }), page.getByRole("heading", { level: 1 })].map(item => item.boundingBox()));
  expect(Math.abs(filters!.y + filters!.height / 2 - view!.y - view!.height / 2)).toBeLessThan(1);
  expect(view!.height).toBeGreaterThanOrEqual(24);
  expect(Math.abs(row!.x - title!.x)).toBeLessThan(3);
  await expect(table.getByRole("columnheader")).toHaveText([/Name/, /Added by/, /Modified/, /Size/, /Actions/]);
  await expect(table.locator("tbody tr")).toContainText([/Design.*Briefcase/, /Brief.txt.*You.*1 KB/, /Notes.txt.*My Grace.*20 B/]);
  // A folder's date says nothing about its contents, so only files show one.
  await expect(table.locator("tbody tr").first().locator("time")).toHaveCount(0);
  await expect(table.locator("tbody tr").nth(1).locator("time")).toHaveCount(1);
  await table.getByRole("button", { name: "Sort by Name" }).click();
  await expect(table.locator("tbody tr").first()).toContainText("Brief.txt");
  // Up, down, then back to folders first, with focus still on the heading.
  await table.getByRole("button", { name: "Sort by Name" }).click();
  await expect(table.locator("tbody tr").first()).toContainText("Notes.txt");
  await table.getByRole("button", { name: "Sort by Name" }).click();
  await expect(table.locator("tbody tr").first()).toContainText("Design");
  await expect(table.getByRole("columnheader", { name: "Name" })).toHaveAttribute("aria-sort", "none");
  await expect(table.getByRole("button", { name: "Sort by Name" })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Grid", exact: true }).click();
  await expect(table).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Brief.txt/ })).toBeVisible();
  // The focus ring goes round the whole tile, not the button inside it.
  const tile = page.getByRole("list", { name: /: folders$/ }).getByRole("listitem");
  await page.getByRole("button", { name: "Grid", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(tile.getByRole("button", { name: /^Design/ })).toBeFocused();
  await expect(tile).toHaveCSS("outline-style", "solid");
  await page.getByRole("list", { name: /: folders$/ }).getByRole("button", { name: /^Design/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Design" })).toBeVisible();
  // The path shares the title's line, so opening a folder does not move the page down.
  const back = await page.getByRole("navigation", { name: "Folder path" }).getByRole("button", { name: "My files" }).boundingBox();
  const here = await page.getByRole("heading", { level: 1, name: "Design" }).boundingBox();
  expect(Math.abs(back!.y + back!.height / 2 - here!.y - here!.height / 2)).toBeLessThan(2);
  await expect(page.getByText("This folder is empty")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Create in c:ada.example / Design");
});

test("the grid shows your own files, reads each once, and never reads someone else's", async ({ page }) => {
  const you = "10000000-0000-4000-8000-000000000001";
  const file = (id: string, name: string, org_id = you) => ({ id, org_id, name, path: name, type: "file", size: 90, content_type: null, visibility: "full", effective_access: ["read"], owner: { type: "carbon", id: org_id }, permanent_url: "http://127.0.0.1:4190/c/x", updated_at: "2026-12-20T09:00:00Z" });
  const items = [file("pic", "Photo.svg"), file("txt", "Plan.md"), file("bad", "Broken.png"), file("zip", "Old.zip"), file("hers", "Hers.svg", "10000000-0000-4000-8000-000000000002")];
  await page.route(/\/api\/v1\/entries(\?|$)/, route => route.fulfill({ json: { items, next_cursor: null } }));
  const reads: string[] = [];
  await page.route(/\/api\/v1\/entries\/\w+\/content$/, route => {
    const id = route.request().url().split("/").at(-2)!;
    reads.push(id);
    return route.fulfill(id === "pic" ? { contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="teal"/></svg>' } : { contentType: "text/plain", body: "Ship the grid" });
  });
  await page.goto("/files");
  const grid = page.getByRole("button", { name: "Grid", exact: true });
  const card = (name: string) => page.getByRole("listitem").filter({ has: page.getByRole("button", { name, exact: true }) });
  await expect(card("Photo.svg").locator("img")).toHaveAttribute("src", /^data:image/);
  await expect(card("Plan.md")).toContainText("Ship the grid");
  // What cannot be shown keeps its icon.
  for (const name of ["Broken.png", "Old.zip", "Hers.svg"]) { await expect(card(name).locator("svg").first()).toBeVisible(); await expect(card(name).locator("img")).toHaveCount(0); }
  await page.getByRole("button", { name: "List", exact: true }).click();
  await grid.click();
  await expect(card("Photo.svg").locator("img")).toBeVisible();
  await page.waitForTimeout(300);
  expect(reads.sort()).toEqual(["bad", "pic", "txt"]);
});

test("small previews outlive a reload, follow the file, and go when the sign-in does", async ({ page, context }) => {
  const you = "10000000-0000-4000-8000-000000000001", gone = "10000000-0000-4000-8000-000000000099";
  const plan = { id: "plan", org_id: you, name: "Plan.md", path: "Plan.md", type: "file", size: 90, content_type: null, visibility: "full", effective_access: ["read"], owner: { type: "carbon", id: you }, permanent_url: "http://127.0.0.1:4190/c/x", updated_at: "2026-12-20T09:00:00Z" };
  const broken = { ...plan, id: "broken", name: "Broken.png", path: "Broken.png" };
  const reads: string[] = [];
  await page.route(/\/api\/v1\/entries(\?|$)/, route => route.fulfill({ json: { items: [plan, broken], next_cursor: null } }));
  await page.route(/\/api\/v1\/entries\/\w+\/content$/, route => { reads.push(route.request().url().split("/").at(-2)!); return route.fulfill({ contentType: "text/plain", body: `Plan of ${plan.updated_at}` }); });
  const kept = () => page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open("briefcase-previews", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { const keys = request.result.transaction("previews").objectStore("previews").getAllKeys(); keys.onsuccess = () => { request.result.close(); resolve(keys.result.map(String)); }; };
  }));
  const mine = [`${you}/broken`, `${you}/plan`];
  await page.goto("/files");
  await expect(page.getByText("Plan of 2026-12-20")).toBeVisible();
  await expect.poll(kept).toEqual(mine);
  // Left behind by someone whose sign-in ended while the browser was closed.
  await page.evaluate(gone => new Promise<void>(resolve => {
    const request = indexedDB.open("briefcase-previews", 1);
    request.onsuccess = () => { const work = request.result.transaction("previews", "readwrite"); work.objectStore("previews").put({ key: `${gone}/theirs`, version: "1", value: null, used: Date.now() }); work.oncomplete = () => { request.result.close(); resolve(); }; };
  }), gone);
  await page.reload();
  await expect(page.getByText("Plan of 2026-12-20")).toBeVisible();
  await expect.poll(kept).toEqual(mine);
  expect(reads.sort()).toEqual(["broken", "plan"]);
  // A new version is read again, once.
  plan.updated_at = "2026-12-21T09:00:00Z";
  await page.reload();
  await expect(page.getByText("Plan of 2026-12-21")).toBeVisible();
  expect(reads.sort()).toEqual(["broken", "plan", "plan"]);
  await expect.poll(kept).toEqual(mine);
  const history = ["briefcase-opened", "briefcase-recent-searches"];
  await page.evaluate(keys => keys.forEach(key => localStorage.setItem(key, '{"account":["notes"]}')), history);
  await context.clearCookies();
  await page.goto("/sign-in?reason=session_ended");
  await expect(page.getByRole("heading", { name: "Sign in again" })).toBeVisible();
  await expect.poll(kept).toEqual([]);
  expect(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), history))
    .toEqual(history.map(() => '{"account":["notes"]}'));
});

test("signing out clears the small previews before it leaves", async ({ page }) => {
  await page.goto("/files");
  await page.evaluate(() => new Promise<void>(resolve => {
    const request = indexedDB.open("briefcase-previews", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("previews", { keyPath: "key" }).createIndex("used", "used");
    request.onsuccess = () => { const work = request.result.transaction("previews", "readwrite"); work.objectStore("previews").put({ key: "10000000-0000-4000-8000-000000000001/x", version: "1", value: null, used: Date.now() }); work.oncomplete = () => { request.result.close(); resolve(); }; };
  }));
  await page.route("**/auth/sign-out", route => route.fulfill({ status: 204 }));
  // Any page that is not the sign-in page, which clears them too.
  await page.route("**/sign-in?signed_out=1", route => route.fulfill({ contentType: "text/html", body: "<h1>Left</h1>" }));
  await page.evaluate(() => { localStorage.setItem("briefcase-opened", "{}"); localStorage.setItem("briefcase-recent-searches", "{}"); });
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Sign out");
  await page.getByRole("option", { name: /^Sign Out/ }).click();
  await expect(page.getByRole("heading", { name: "Left" })).toBeVisible();
  expect(await page.evaluate(() => [localStorage.getItem("briefcase-opened"), localStorage.getItem("briefcase-recent-searches")])).toEqual([null, null]);
  expect(await page.evaluate(() => new Promise(resolve => { const request = indexedDB.open("briefcase-previews", 1); request.onsuccess = () => { const count = request.result.transaction("previews").objectStore("previews").count(); count.onsuccess = () => resolve(count.result); }; }))).toBe(0);
});

test("each page and each folder remembers its own List or Grid", async ({ page }) => {
  const you = "10000000-0000-4000-8000-000000000001";
  const entry = (id: string, name: string, type: string, path = name) => ({ id, org_id: you, name, path, type, size: null, content_type: null, visibility: "full", effective_access: ["read"], owner: { type: "carbon", id: you }, permanent_url: "http://127.0.0.1:4190/c/x", updated_at: "2026-12-20T09:00:00Z" });
  const designs = entry("a", "Designs", "folder");
  const folders: Record<string, object[]> = { "": [designs, entry("b", "Notes", "folder")], Designs: [entry("c", "Mark.zip", "file", "Designs/Mark.zip")], Notes: [entry("d", "Plan.zip", "file", "Notes/Plan.zip")] };
  await page.route(/\/api\/v1\/entries(\?|$)/, route => route.fulfill({ json: { items: folders[new URL(route.request().url()).searchParams.get("path") ?? ""] ?? [], next_cursor: null } }));
  await page.route(/\/api\/v1\/paths\//, route => route.fulfill({ json: route.request().url().endsWith("Designs") ? designs : entry("b", "Notes", "folder") }));
  const view = (name: string) => page.getByRole("button", { name, exact: true });
  const open = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await page.goto("/files");
  await expect(view("Grid")).toHaveAttribute("aria-pressed", "true");
  // Grid comes first.
  await expect(page.getByRole("group", { name: "View" }).getByRole("button").first()).toHaveAccessibleName("Grid");
  await open("Designs");
  await expect(page.getByRole("heading", { level: 1, name: "Designs" })).toBeVisible();
  await view("List").click();
  await expect(page.getByRole("table")).toContainText("Mark.zip");
  // Only that folder changed: not the page above it, a folder beside it, or another page.
  await page.goBack();
  await expect(view("Notes")).toBeVisible();
  await expect(view("Grid")).toHaveAttribute("aria-pressed", "true");
  await open("Notes");
  await expect(page.getByRole("heading", { level: 1, name: "Notes" })).toBeVisible();
  await expect(view("Grid")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("navigation", { name: "Briefcase", exact: true }).getByRole("link", { name: "Recent" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Recent" })).toBeVisible();
  await expect(view("Grid")).toHaveAttribute("aria-pressed", "true");
  // It outlives a reload, and no folder name is kept in the browser.
  await page.goto("/files?path=Designs");
  await expect(page.getByRole("table")).toContainText("Mark.zip");
  await expect(view("List")).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => localStorage.getItem("briefcase-file-views"))).toBe('["a"]');
  await view("Grid").click();
  await page.reload();
  await expect(view("Mark.zip")).toBeVisible();
  await expect(view("Grid")).toHaveAttribute("aria-pressed", "true");
  // A choice made before the folder has loaded counts too.
  let answer = () => {};
  await page.route(/\/api\/v1\/paths\//, async route => { await new Promise<void>(resolve => { answer = resolve; }); await route.fulfill({ json: designs }); });
  await page.reload();
  await expect(view("Mark.zip")).toBeVisible();
  await view("List").click();
  await expect(page.getByRole("table")).toContainText("Mark.zip");
  answer();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("briefcase-file-views"))).toBe('["a"]');
  await expect(view("List")).toHaveAttribute("aria-pressed", "true");
});

test("folders open without asking the server for the page, load while the pointer rests on them, and are kept for going back", async ({ page }) => {
  const you = "10000000-0000-4000-8000-000000000001";
  const entry = (id: string, name: string, type: string, path = name) => ({ id, org_id: you, name, path, type, size: null, content_type: null, visibility: "full", effective_access: ["read"], owner: { type: "carbon", id: you }, permanent_url: "http://127.0.0.1:4190/c/x", updated_at: "2026-12-20T09:00:00Z" });
  const folders: Record<string, object[]> = { "": [entry("a", "Designs", "folder"), entry("b", "Old.zip", "file")], Designs: [entry("c", "Logos", "folder", "Designs/Logos")], "Designs/Logos": [entry("d", "Mark.zip", "file", "Designs/Logos/Mark.zip")] };
  const asked: string[] = [], pages: string[] = [];
  await page.route(/\/api\/v1\/entries(\?|$)/, route => { const path = new URL(route.request().url()).searchParams.get("path") ?? ""; asked.push(path); return route.fulfill({ json: { items: folders[path], next_cursor: null } }); });
  await page.route(/\/api\/v1\/paths\//, route => { const path = decodeURIComponent(new URL(route.request().url()).pathname).split("/").slice(5).join("/"); return route.fulfill({ json: entry(path, path.split("/").at(-1)!, "folder", path) }); });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const title = (name: string) => page.getByRole("heading", { level: 1, name });
  await page.goto("/files");
  await expect(button("Designs")).toBeVisible();
  await page.waitForLoadState("networkidle");
  page.on("request", request => { if (/\/files\?.*_rsc=/.test(request.url())) pages.push(request.url()); });

  await button("Designs").hover();
  await expect.poll(() => asked).toEqual(["", "Designs"]);
  await button("Designs").click();
  await expect(title("Designs")).toBeVisible();
  await expect(page).toHaveURL(/\/files\?path=Designs&drive=/);
  await button("Logos").click();
  await expect(button("Mark.zip")).toBeVisible();
  // Back by the path, by the browser and by the sidebar, with nothing asked for again.
  await page.getByRole("navigation", { name: "Folder path" }).getByRole("button", { name: "My files" }).click();
  await expect(button("Old.zip")).toBeVisible();
  await page.goBack();
  await expect(title("Logos")).toBeVisible();
  await page.goBack();
  await expect(title("Designs")).toBeVisible();
  expect(pages).toEqual([]);
  await page.getByRole("complementary").getByRole("link", { name: "My files", exact: true }).click();
  await expect(title("My files")).toBeVisible();
  await expect(button("Old.zip")).toBeVisible();
  expect(asked).toEqual(["", "Designs", "Designs/Logos"]);
  // The address is the folder's own, so it still opens there.
  await page.goto("/files?path=Designs%2FLogos");
  await expect(title("Logos")).toBeVisible();
  await expect(button("Mark.zip")).toBeVisible();
});

test("My files offers a first upload in an empty drive and creates folders in that root", async ({ page }) => {
  await page.route("**/api/v1/entries*", route => route.fulfill({ json: { items: [], next_cursor: null } }));
  await page.goto("/files");
  await expect(page.getByText("No files yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose files" })).toBeVisible();
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Create in c:ada.example / My files");
  await page.getByRole("textbox", { name: "Folder name" }).fill("Sales");
  const created = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/api/v1/entries"));
  await page.getByRole("button", { name: "Create Folder", exact: true }).click();
  expect((await created).postDataJSON()).toMatchObject({ name: "Sales", parent_id: "10000000-0000-4000-8000-000000000005" });
});

test("compact navigation shows every destination and preserves keyboard destinations", async ({ page }) => {
  await page.goto("/files");
  const nav = page.getByRole("navigation", { name: "Briefcase", exact: true });
  await expect(nav.getByRole("link")).toHaveCount(8);
  await expect(nav.getByRole("link").first()).toHaveText("My files");
  await nav.getByRole("link", { name: "Organizations" }).click();
  await expect(page).toHaveURL(/\/organizations$/);
  await page.reload();
  await expect(nav.getByRole("link", { name: "Organizations" })).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("1");
  await expect(page.getByRole("heading", { name: "My files", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = await openSections(page);
  // The sheet opens at half height, with Contacts further down.
  await menu.getByRole("link", { name: "Contacts" }).press("Enter");
  await expect(menu).toBeHidden();
  await expect(page).toHaveURL(/\/contacts$/);
});

test("a failed next page keeps the files and retries only that page", async ({ page }) => {
  const first = { id: "first", type: "file", name: "First.txt", path: "First.txt", size: 100, effective_access: ["read"] };
  let firstLoads = 0;
  let nextLoads = 0;
  await page.route("**/api/v1/entries*", route => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (!cursor) {
      firstLoads++;
      return route.fulfill({ json: { items: [first], next_cursor: "second" } });
    }
    if (++nextLoads === 1) return route.fulfill({ status: 400, json: { code: "bad_page", message: "Could not read the next page." } });
    const second = { ...first, id: "second", name: "Second.txt", path: "Second.txt" };
    return route.fulfill({ json: { items: [second], next_cursor: null } });
  });
  await page.goto("/files");
  const file = page.getByRole("button", { name: "First.txt", exact: true });
  await expect(file).toBeVisible();
  const before = firstLoads;
  await page.getByRole("button", { name: "Load More" }).click();
  const retry = page.getByRole("button", { name: "Try Again" });
  await expect(retry).toBeVisible();
  await expect(file).toBeVisible();
  await retry.click();
  await expect(page.getByRole("button", { name: "Second.txt", exact: true })).toBeVisible();
  await expect(file).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(firstLoads).toBe(before);
  expect(nextLoads).toBe(2);
});

test("the workspace supports compact navigation and combined drive filters", async ({ page }) => {
  await page.goto("/files");
  await expect(page.getByRole("button", { name: /^Actions for Product-roadmap/ })).toBeVisible();

  const sidebar = page.getByRole("separator", { name: "Sidebar width" });
  await page.keyboard.press("Control+b");
  await expect(sidebar).toHaveAttribute("aria-valuetext", "Icons only");
  // Folded, every destination is still its own link.
  await expect(page.getByRole("complementary").getByRole("link", { name: "My files", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Briefcase", exact: true }).getByRole("link")).toHaveCount(8);
  await page.keyboard.press("Control+b");
  await expect(sidebar).toHaveAttribute("aria-valuetext", /pixels$/);

  const filters = page.getByRole("group", { name: "Drive filters" });
  await filters.getByRole("button", { name: "Type: any" }).click();
  // The menu starts at Any and lines up with its button.
  await expect(page.getByRole("menuitemradio", { name: "Any type" })).toBeChecked();
  expect(Math.abs((await page.getByRole("menu").boundingBox())!.x - (await filters.locator("button").first().boundingBox())!.x)).toBeLessThan(2);
  await page.getByRole("menuitemradio", { name: "Images", exact: true }).click();
  await expect(filters.getByRole("button", { name: "Type: Images" })).toBeFocused();
  // One click goes from an open filter to the next.
  await filters.getByRole("button", { name: "Type: Images" }).click();
  await filters.getByRole("button", { name: "Status: any" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Any status" })).toBeChecked();
  const combined = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === "/api/v1/entries" && url.searchParams.get("filter") === "is:image is:expiring";
  });
  await page.getByRole("menuitemradio", { name: "Sharing ends soon", exact: true }).click();
  await combined;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await filters.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(filters.getByRole("button", { name: "Type: any" })).toBeVisible();
  await expect(filters.getByRole("button", { name: "Status: any" })).toBeVisible();

  const menu = await openSections(page);
  await expect(menu.getByRole("button", { name: "Add another account" })).toBeAttached();
  // The row sits at the half-height sheet's lower edge, where a pointer can miss it.
  await menu.getByRole("link", { name: "Shared with me" }).press("Enter");
  await expect(menu).toBeHidden();
  await expect(page.getByRole("heading", { name: "Shared with me", level: 1 })).toBeVisible();
});

const driveId = "10000000-0000-4000-8000-000000000001";
const report = { id: "report", org_id: driveId, parent_id: "design", type: "file", name: "Report.txt", path: "Design/Report.txt", size: 20, content_type: "text/plain", effective_access: ["read", "write", "update"], permanent_url: "http://127.0.0.1:4190/c:ada.example/Design/Report.txt", updated_at: "2026-12-02T00:00:00Z", deleted_at: null };
const design = { ...report, id: "design", type: "folder", name: "Design", path: "Design", size: null, content_type: null };

async function designFolder(page: import("@playwright/test").Page, access = design.effective_access) {
  await page.route("**/api/v1/entries*", route => route.fulfill({ json: { items: [report, { ...design, id: "drafts", name: "Drafts", path: "Design/Drafts" }], next_cursor: null } }));
  await page.route("**/api/v1/entries/report", route => route.fulfill({ json: report }));
  await page.route("**/api/v1/paths/**", route => route.fulfill({ json: { ...design, effective_access: access } }));
  await page.goto("/files?path=Design");
  await expect(page.getByRole("button", { name: "Report.txt", exact: true })).toBeVisible();
}

test("details open beside the files, take focus and give it back", async ({ page }) => {
  await designFolder(page);
  await page.getByRole("button", { name: "List", exact: true }).click();
  const files = page.getByRole("table", { name: "Files in this folder" });
  const main = page.getByRole("main");
  const alone = (await files.boundingBox())!;
  const frame = (await main.boundingBox())!;
  // Nothing is held back for details while they are closed.
  expect(frame.x + frame.width - (alone.x + alone.width)).toBeLessThan(80);

  const actions = page.getByRole("button", { name: "Actions for Report.txt" });
  await actions.click();
  await page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "View details" }).click();
  const details = page.getByRole("dialog", { name: "Report.txt" });
  const close = details.getByRole("button", { name: "Close details" });
  await expect(close).toBeFocused();
  const panel = (await details.boundingBox())!;
  const beside = (await files.boundingBox())!;
  expect(panel.x).toBeGreaterThanOrEqual(beside.x + beside.width);
  expect(panel.y + panel.height).toBeLessThanOrEqual(1000);
  await page.screenshot({ path: "test-results/details-beside.png" });

  // Escape closes the menu in front first, then the details.
  await page.getByRole("button", { name: "Actions for Drafts" }).click();
  await expect(page.getByRole("dialog", { name: "Actions", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Actions", exact: true })).toHaveCount(0);
  await expect(details).toBeVisible();
  await page.getByRole("button", { name: "Type: any" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(details).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(actions).toBeFocused();

  // At the narrowest width with a side panel the files keep usable room.
  await page.setViewportSize({ width: 1024, height: 768 });
  await actions.click();
  await page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "View details" }).click();
  await expect(details).toBeVisible();
  await expect(page.getByRole("button", { name: "Report.txt", exact: true })).toHaveAttribute("aria-current", "true");
  expect((await files.boundingBox())!.width).toBeGreaterThan(300);
  await page.screenshot({ path: "test-results/details-1024.png" });
  // Moving to another folder leaves the old file's details behind.
  await page.getByRole("button", { name: "Drafts", exact: true }).click();
  await expect(details).toHaveCount(0);
});

test("the three-dot menu shares, copies, downloads, renames, moves and bins, with undo", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const full = { ...report, effective_access: ["read", "write", "update", "delete"] };
  await page.route("**/api/v1/entries*", route => {
    const path = new URL(route.request().url()).searchParams.get("path");
    return route.fulfill({ json: { items: path === "Design" ? [full, { ...design, id: "locked", name: "Locked", path: "Design/Locked", effective_access: ["read"] }] : path ? [] : [design, { ...design, id: "archive", name: "Archive", path: "Archive" }], next_cursor: null } });
  });
  const sent: { method: string; path: string; body: unknown }[] = [];
  await page.route(/\/api\/v1\/(entries\/report|bin\/report\/restore)$/, route => {
    const request = route.request();
    if (request.method() !== "GET") sent.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postData() ? request.postDataJSON() : null });
    return route.fulfill({ json: full });
  });
  await page.route("**/api/v1/paths/**", route => route.fulfill({ json: { ...design, id: route.request().url().endsWith("/Archive") ? "archive" : "design" } }));
  await page.goto("/files?path=Design");
  const trigger = page.getByRole("button", { name: "Actions for Report.txt" });
  const choose = async (name: string) => { await trigger.click(); await page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name, exact: true }).click(); };

  // By keyboard: it opens, walks with the arrows and gives focus back.
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Actions", exact: true }).locator("button, a")).toHaveText(["Preview", "Share", "Copy link", "Download", "Rename", "Move to folder", "View details", "Move to bin"]);
  await expect(page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("link", { name: "Download" })).toHaveAttribute("href", "/api/v1/entries/report/download");
  const item = (name: string) => page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name, exact: true });
  await page.keyboard.press("ArrowDown");
  await expect(item("Preview")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item("Share")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item("Copy link")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Link copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(report.permanent_url);
  await expect(trigger).toBeFocused();

  // Only what the account may do is offered.
  await page.getByRole("button", { name: "Actions for Locked" }).click();
  await expect(page.getByRole("dialog", { name: "Actions", exact: true }).locator("button, a")).toHaveText(["Open folder", "Share", "Copy link", "Download", "View details"]);
  await page.keyboard.press("Escape");

  await choose("Rename");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
  await page.keyboard.type("Summary");
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Summary.txt");
  await dialog.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await choose("Move to folder");
  await expect(dialog.getByRole("button", { name: "Move here" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Top level" }).click();
  await dialog.getByRole("button", { name: "Archive" }).click();
  await dialog.getByRole("button", { name: "Move here" }).click();
  await expect(dialog).toHaveCount(0);

  await trigger.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(item("Preview")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item("Share")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Share Report.txt" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await choose("Move to bin");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Report.txt is back")).toBeVisible();
  expect(sent).toEqual([
    { method: "PATCH", path: "/api/v1/entries/report", body: { name: "Summary.txt" } },
    { method: "PATCH", path: "/api/v1/entries/report", body: { parent_id: "archive" } },
    { method: "DELETE", path: "/api/v1/entries/report", body: null },
    { method: "POST", path: "/api/v1/bin/report/restore", body: {} },
  ]);
});

test("a file opens in a lightbox: arrows in the order shown, facts, sharing, versions, and back to its row", async ({ page }) => {
  const day = (n: number) => `2026-11-0${n}T09:00:00Z`;
  const file = (id: string, name: string, extra = {}) => ({ ...report, id, name, path: `Design/${name}`, render: "code", visibility: "full", created_at: day(1), updated_at: day(3), self_destruct_at: null as string | null, owner: { type: "carbon", id: driveId }, origin_app_id: null, effective_access: ["read", "write", "update", "delete", "manage_permissions"], ...extra });
  const items = [file("a", "Alpha.txt", { size: 30 }), file("b", "Beta.txt", { size: 10, self_destruct_at: "2027-01-05T00:00:00Z" }), file("c", "Gamma.txt", { size: 20 })];
  const sent: string[] = [];
  await page.route("**/api/v1/entries*", route => route.fulfill({ json: { items: [design, ...items], next_cursor: null } }));
  await page.route("**/api/v1/paths/**", route => route.fulfill({ json: design }));
  await page.route(/\/api\/v1\/entries\/[abc](\/.*)?$/, route => {
    const request = route.request(), [, id, rest = ""] = new URL(request.url()).pathname.match(/entries\/(\w)(.*)$/)!;
    if (request.method() !== "GET") { sent.push(`${request.method()} ${id}${rest}`); if (rest === "/self-destruct") items[1].self_destruct_at = null; if (request.method() === "PATCH") items[0].name = request.postDataJSON().name; return route.fulfill({ json: {} }); }
    if (rest === "/content") return route.fulfill({ contentType: "text/plain", body: `Words of ${id}` });
    if (rest === "/versions") return route.fulfill({ json: { next_cursor: null, items: id === "a" ? [3, 2].map(n => ({ id: `v${n}`, size: 10 * n, content_type: "text/plain", created_at: day(n) })) : [] } });
    if (rest === "/activity") return route.fulfill({ json: { items: [] } });
    if (rest === "/link-access") return route.fulfill({ json: { enabled: false, effective: false, can_manage: true, inherited_from: null, expires_at: null, url: null } });
    if (rest === "/invitations") return route.fulfill({ json: { next_cursor: null, items: [{ id: "g", principal: { type: "team", id: "t", name: "Design team" }, access: ["read"], inherit: false, expires_at: null }] } });
    return route.fulfill({ json: items.find(item => item.id === id) });
  });
  await page.goto("/files?path=Design");
  await page.getByRole("button", { name: "List", exact: true }).click();
  // By size: Beta, Gamma, Alpha. The arrows follow what is on the page.
  await page.getByRole("button", { name: "Sort by Size" }).click();
  const row = page.getByRole("button", { name: "Gamma.txt", exact: true });
  await row.click();
  const box = page.getByRole("dialog");
  await expect(page.getByRole("dialog", { name: "Gamma.txt" })).toBeVisible();
  await expect(box.getByText("2 of 3")).toBeVisible();
  await expect(box.getByText("Words of c")).toBeVisible();
  // The file covers the top bar, and the search opens over the file.
  for (const covered of [page.getByRole("search", { includeHidden: true }), page.locator("header button[aria-label^='Notifications']")]) {
    expect(await covered.first().evaluate(element => { const { x, y, width, height } = element.getBoundingClientRect(); const top = document.elementFromPoint(x + width / 2, y + height / 2); return !!top && element.contains(top); })).toBe(false);
  }
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog", { name: "Search Briefcase" }).getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Search Briefcase" })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Gamma.txt" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog", { name: "Alpha.txt" })).toBeVisible();
  await expect(box.getByText("3 of 3")).toBeVisible();
  await expect(box.getByRole("button", { name: "Next file" })).toBeHidden();

  // Everything in the bar opens under its button, at one width, and the file does not move.
  const picture = box.locator("pre");
  const place = await picture.boundingBox();
  const at = async (name: string) => (await page.getByRole("dialog", { name, exact: true }).boundingBox())!;
  await box.getByRole("button", { name: "Details", exact: true }).click();
  const facts = page.getByRole("dialog", { name: "Details", exact: true });
  await expect(facts.getByRole("listitem").filter({ hasText: "You" }).first()).toContainText("Owner");
  await expect(facts.getByRole("listitem").filter({ hasText: "Design team" })).toContainText("Can view");
  // The details follow the arrow keys and the arrows.
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("dialog", { name: "Gamma.txt" })).toBeVisible();
  await box.getByRole("button", { name: "Next file" }).click();
  await expect(page.getByRole("dialog", { name: "Alpha.txt" })).toBeVisible();
  await facts.getByRole("button", { name: /^Restore version from/ }).click();
  await expect(page.getByText("Version restored")).toBeVisible();
  await page.waitForTimeout(300);
  const details = await at("Details");
  expect(await picture.boundingBox()).toEqual(place);

  // Manage and the Share button swap it for sharing. A half-filled share is kept while it is closed.
  await facts.getByRole("button", { name: "Manage" }).click();
  await expect(facts).toHaveCount(0);
  const share = page.getByRole("dialog", { name: "Share", exact: true });
  await expect(share.getByRole("button", { name: "Can view, change access for Design team" })).toBeVisible();
  await expect(share.getByRole("button", { name: "Share", exact: true })).toHaveCount(0);
  // What the team may do is a menu over the popover. Escape closes only the menu, and a choice replaces the access.
  const changes: unknown[] = [];
  page.on("request", request => { if (/\/invitations/.test(request.url()) && request.method() !== "GET") changes.push([request.method(), request.postDataJSON()]); });
  const access = share.getByRole("button", { name: "Can view, change access for Design team" }), choices = page.getByRole("dialog", { name: "Access for Design team" });
  await access.click();
  await expect(choices.getByRole("button")).toHaveText(["Can view", "Can edit", "Remove access"]);
  await expect(choices.getByRole("button", { name: "Can view" })).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");
  await expect(choices).toHaveCount(0);
  await expect(share).toBeVisible();
  await expect(access).toBeFocused();
  await access.press("Enter");
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
  await expect(page.getByText("Design team can edit")).toBeVisible();
  await expect(share).toBeVisible();
  await access.click();
  await choices.getByRole("button", { name: "Remove access" }).click();
  await expect(page.getByText("Access removed")).toBeVisible();
  expect(changes).toEqual([["POST", { principal: { type: "team", id: "t" }, access: ["read", "update"], inherit: false }], ["DELETE", null]]);
  // The link is a switch, and it can be copied while it is on.
  let on = false;
  await page.route(/\/entries\/[^/]+\/link-access$/, route => {
    if (route.request().method() === "PUT") on = route.request().postDataJSON().enabled;
    return route.fulfill({ json: { enabled: on, effective: on, can_manage: true, inherited_from: null, expires_at: null, url: on ? "https://example.test/s/alpha" : null } });
  });
  const link = share.getByRole("switch", { name: "Anyone with the link can view" });
  await expect(share.getByRole("button", { name: "Copy Link" })).toHaveCount(0);
  await link.click();
  await expect(link).toBeChecked();
  await expect(share.getByText(/^example\.test/)).toBeVisible();
  // Pressing the address itself copies, not only the icon at its end. With motion on, as a pressed button moves.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const address = (await share.getByText(/^example\.test/).boundingBox())!;
  await page.mouse.move(address.x + 10, address.y + address.height / 2);
  await page.mouse.down(); await page.waitForTimeout(120); await page.mouse.up();
  await expect(share.getByRole("button", { name: "Copy Link" })).toHaveAttribute("data-copy-state", "copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("https://example.test/s/alpha");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(share.getByRole("button", { name: "Copy Link" })).toBeVisible();
  await link.click();
  await expect(link).not.toBeChecked();
  await expect(share.getByRole("button", { name: "Copy Link" })).toHaveCount(0);
  // The one field finds teams too, and the rest of the form comes once one is chosen.
  const field = share.getByRole("combobox", { name: "Name or ID" });
  await expect(share.getByRole("combobox", { name: "Access" })).toHaveCount(0);
  await field.fill("design");
  await share.getByRole("option", { name: /Team/ }).first().click();
  await expect(share.getByLabel("Selected recipient")).toContainText("Team");
  await expect(share.getByRole("combobox", { name: "Access" })).toBeVisible();
  await expect(share.getByRole("button", { name: "Share", exact: true })).toBeEnabled();
  await share.getByRole("combobox", { name: "Name or ID" }).fill("gra");
  await page.waitForTimeout(300);
  const sharing = await at("Share");
  expect([sharing.y, sharing.width]).toEqual([details.y, details.width]);
  const button = (await box.getByRole("button", { name: "Share", exact: true }).boundingBox())!;
  expect(Math.abs(sharing.x + sharing.width - button.x - button.width)).toBeLessThanOrEqual(1);
  // One click beside the file closes the popover, not the file.
  await page.mouse.click(20, 300);
  await expect(share).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Alpha.txt" })).toBeVisible();
  await box.getByRole("button", { name: "Share", exact: true }).click();
  await expect(share.getByRole("combobox", { name: "Name or ID" })).toHaveValue("gra");
  await box.getByRole("button", { name: "Share", exact: true }).click();
  await expect(share).toHaveCount(0);

  await box.getByRole("button", { name: "Actions for Alpha.txt" }).click();
  await expect(page.getByRole("dialog", { name: "Actions", exact: true }).locator("button, a")).toHaveText(["Share", "Copy link", "Download", "Rename", "Move to folder", "Move to bin"]);
  await page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "Move to folder" }).click();
  await expect(page.getByRole("dialog", { name: "Move to a folder" }).getByRole("button", { name: "Move here" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(1);

  // Rename happens in the name itself. Arrows move in it, and Escape puts it back.
  const rename = async () => { await box.getByRole("button", { name: "Actions for Alpha.txt" }).click(); await page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "Rename" }).click(); await expect(box.getByRole("textbox", { name: "Name" })).toBeFocused(); };
  await rename();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("x");
  await page.keyboard.press("Escape");
  await expect(box.getByRole("textbox", { name: "Name" })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Alpha.txt" })).toBeVisible();
  await rename();
  await page.keyboard.type("Omega");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Omega.txt" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(row).toBeFocused();

  // With the details open, a click shows the next file there, and its picture opens the lightbox.
  await page.getByRole("button", { name: "Actions for Gamma.txt" }).click();
  await page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "View details" }).click();
  await expect(page.getByRole("dialog", { name: "Gamma.txt" }).getByText("Words of c")).toBeVisible();
  await page.getByRole("button", { name: /^Beta.txt/ }).click();
  const panel = page.getByRole("dialog", { name: "Beta.txt" });
  await panel.getByRole("button", { name: "Keep this file" }).click();
  await expect(panel.getByRole("button", { name: "Keep this file" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Open Beta.txt" }).click();
  await expect(box.getByRole("button", { name: "Next file" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog", { name: "Gamma.txt" })).toBeVisible();
  // A click beside the file goes back, and the details have moved on with it.
  await page.mouse.click(20, 200);
  await expect(page.getByRole("button", { name: "Next file" })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Gamma.txt" }).getByRole("button", { name: "Close details" })).toBeFocused();
  expect(sent).toEqual(["POST a/versions/v2/restore", "POST a/invitations", "DELETE a/invitations/g", "PATCH a", "DELETE b/self-destruct"]);
});

test("details open in a drawer when there is no room beside the files", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await designFolder(page);
  const actions = page.getByRole("button", { name: "Actions for Report.txt" });
  await actions.click();
  await page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "View details" }).click();
  const drawer = page.getByRole("dialog", { name: "Report.txt" });
  await expect(drawer).toBeInViewport({ ratio: 0.95 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/details-drawer.png" });
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(actions).toBeFocused();
});

test("creating from the sidebar stays in the open folder, and a delete timer covers one upload", async ({ page }) => {
  await designFolder(page);
  const uploads: string[] = [];
  await page.route("**/api/v1/uploads", route => { uploads.push(route.request().postData() ?? ""); return route.fulfill({ json: report }); });
  await page.getByRole("button", { name: "Upload files", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Upload files" });
  await expect(dialog).toContainText("c:ada.example / Design");
  await expect(page).toHaveURL(/\/files\?path=Design$/);
  await dialog.getByLabel(/^Delete automatically after/).fill("60");
  const input = page.locator('input[type="file"]');
  const file = (name: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
  await input.setInputFiles(file("temporary.txt"));
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => uploads.length).toBe(1);
  await input.setInputFiles(file("kept.txt"));
  await expect.poll(() => uploads.length).toBe(2);
  expect(uploads[0]).toContain("self_destruct_minutes");
  expect(uploads[0]).toContain("design");
  expect(uploads[1]).not.toContain("self_destruct_minutes");
});

test("creating in a folder you can only read says why", async ({ page }) => {
  await designFolder(page, ["read"]);
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await expect(page.getByText("You can’t add files here")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "New Folder" })).toHaveCount(0);
  await expect(page).toHaveURL(/\/files\?path=Design$/);
});

test("one search in the top bar finds files and pages, and opens a file beside its folder", async ({ page }) => {
  await designFolder(page);
  // The file route answers the page's own request too, so use the entry the fixture server knows.
  const known = { ...report, id: "10000000-0000-4000-8000-000000000014", name: "Quarterly report.txt", path: "Design/Quarterly report.txt" };
  const asked: string[] = [];
  let fail = false;
  await page.route("**/api/v1/search*", route => {
    asked.push(new URL(route.request().url()).searchParams.get("q")!);
    return fail ? route.fulfill({ status: 400, json: { error: { code: "bad", message: "Search is unavailable." } } })
      : route.fulfill({ json: { items: ["sales", "recent"].includes(asked.at(-1)!) ? [{ entry: known, score: 1, filename_match: false, content_hits: 2, snippets: ["<b>Sales</b> for the quarterly review"] }] : [] } });
  });
  // One search, in the bar above the page, and none in the sidebar.
  const bars = page.getByRole("search");
  const field = page.getByRole("combobox", { name: "Search Briefcase" });
  await expect(field).toHaveCount(1);
  const bar = (await bars.boundingBox())!;
  const main = (await page.getByRole("main").boundingBox())!;
  expect(Math.abs(bar.x + bar.width / 2 - 720)).toBeLessThanOrEqual(1);
  expect(bar.y + bar.height).toBeLessThanOrEqual(main.y);
  expect(main.y + main.height).toBeLessThanOrEqual(1000);

  await field.click();
  const list = page.getByRole("listbox", { name: "Results" });
  // Nothing typed: the files of late, and no searches yet.
  await expect(bars.getByRole("group", { name: "Recent files" }).getByRole("option").first()).toBeVisible();
  await expect(bars.getByRole("group", { name: "Recent searches" })).toHaveCount(0);
  await field.fill("sales");
  const result = bars.getByRole("option", { name: /Quarterly report.txt/ });
  await expect(result).toContainText("My files / Design");
  await expect(result).toContainText("Sales for the quarterly review");
  await expect(result).toContainText("2 matches inside");
  await expect(result.locator("mark")).toHaveText(["Sales"]);
  // The results hang from the field and leave the page where it was.
  const drop = (await list.boundingBox())!;
  expect(drop.y).toBeGreaterThan(bar.y + bar.height);
  expect((await page.getByRole("main").boundingBox())!).toEqual(main);
  expect(asked).toEqual(["sales"]);
  await expect(result).toHaveAttribute("aria-selected", "true");
  await field.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(page).toHaveURL(/\/files\?path=Design&entry=/);
  const details = page.getByRole("dialog", { name: "Quarterly report.txt" });
  await expect(details).toBeVisible();
  await details.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).toHaveURL(/\/files\?path=Design$/);

  // A key opens it, Escape closes it and gives focus back, and the last search is one click away.
  const details2 = page.getByRole("button", { name: "Folder details and sharing" });
  await details2.focus();
  await page.keyboard.press("/");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(details2).toBeFocused();
  await page.keyboard.press("ControlOrMeta+k");
  await bars.getByRole("option", { name: "sales", exact: true }).click();
  await expect(field).toHaveValue("sales");
  await expect(result).toBeVisible();
  await field.fill("organ");
  await expect(bars.getByRole("option", { name: /^Organizations/ })).toHaveAttribute("aria-selected", "true");
  // A file comes before a page of the same name.
  await field.fill("recent");
  await expect(bars.getByRole("option")).toContainText([/Quarterly report.txt/, /^Recent/]);
  await expect(bars.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await field.fill("zzzz");
  await expect(bars.getByText("Nothing matches “zzzz”")).toBeVisible();
  fail = true;
  await field.fill("broken");
  await expect(bars.getByText("Search is unavailable.", { exact: false })).toBeVisible();
  const asks = asked.length;
  await bars.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => asked.length).toBeGreaterThan(asks);
  // A click anywhere else closes it.
  await page.getByRole("heading", { level: 1 }).click();
  await expect(list).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search Briefcase" });
  await expect(dialog.getByRole("combobox", { name: "Search Briefcase" })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // It fills the screen, and its arrow goes back to the page.
  await expect.poll(() => dialog.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  await dialog.getByRole("button", { name: "Close search" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("search finds files from their first letters, forgives a typo, remembers what you opened, and keeps the top row still", async ({ page }) => {
  const you = "10000000-0000-4000-8000-000000000001";
  const entry = (id: string, name: string, path = name) => ({ ...report, id, org_id: you, name, path, type: "file", content_type: "text/plain", deleted_at: null, updated_at: "2026-12-20T09:00:00Z" });
  const model = entry("model", "Pricing model.txt"), deep = entry("deep", "Repricing.txt", "Archive/Repricing.txt"), shared = { ...entry("shared", "Pricing.txt"), org_id: "10000000-0000-4000-8000-000000000002" };
  let answer = () => {}, hold = true;
  const filters: string[] = [];
  await page.route(/\/api\/v1\/entries(\?|$)/, route => {
    const filter = new URL(route.request().url()).searchParams.get("filter") ?? "";
    if (filter.startsWith("name:")) filters.push(filter);
    return route.fulfill({ json: { items: filter === "last:100" ? [model, entry("notes", "Notes.txt")] : filter === "name:'pric'" ? [model, deep] : filter ? [] : [model], next_cursor: null } });
  });
  await page.route(/\/api\/v1\/entries\/\w+$/, route => route.fulfill({ json: model }));
  await page.route(/\/api\/v1\/entries\/\w+\/content$/, route => route.fulfill({ contentType: "text/plain", body: "Words" }));
  await page.route("**/api/v1/search*", async route => {
    const asked = new URL(route.request().url()).searchParams.get("q");
    if (hold) await new Promise<void>(resolve => { answer = resolve; });
    return route.fulfill({ json: { items: asked === "pric" ? [{ entry: shared, score: 1, filename_match: true, content_hits: 0 }] : [] } });
  });
  await page.goto("/files");
  const box = page.getByRole("combobox", { name: "Search Briefcase" }), rows = page.getByRole("search").getByRole("option");
  await page.keyboard.press("/");
  await expect(rows.filter({ hasText: "Notes.txt" })).toBeVisible();
  await box.fill("pric");
  // The file it knows is there before the service answers, and stays on top once it has.
  await expect(rows.first()).toContainText("Pricing model.txt");
  await expect(rows.first()).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => filters).toEqual(["name:'pric'"]);
  await expect(rows).toContainText(["Pricing model.txt", "Repricing.txt"]);
  await expect.poll(() => { answer(); return rows.count(); }).toBe(3);
  await expect(rows).toContainText(["Pricing model.txt", "Pricing.txt", "Repricing.txt"]);
  hold = false;
  await box.fill("notse");
  await expect(rows).toContainText(["Notes.txt"]);
  // Enter pressed before the answer waits for it.
  await box.fill("pricng mdoel");
  await box.press("Enter");
  await expect(page).toHaveURL(/entry=model/);
  // Opened once, it now leads the files of late, even after a reload, until you sign out.
  await page.goto("/files");
  await page.getByRole("button", { name: "Pricing model.txt", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("briefcase-opened") ?? "")).toContain("Pricing model.txt");
  await page.goto("/settings");
  await page.keyboard.press("/");
  await expect(rows.first()).toContainText("Pricing model.txt");
});

test("search narrows by type, person and time, with or without words, and starts fresh each time", async ({ page }) => {
  const you = "10000000-0000-4000-8000-000000000001", grace = "10000000-0000-4000-8000-000000000002";
  const entry = (name: string, org_id = you, updated_at = new Date().toISOString(), type = "file") => ({ ...report, id: name.replace(/\W/g, "-"), org_id, name, path: name, type, content_type: null, deleted_at: null, updated_at });
  const everything = [entry("Trip notes.md"), entry("Trip beach.png", grace), entry("Trip home.png"), entry("Trip old.png", grace, "2020-01-01T00:00:00Z"), entry("Trips", you, undefined, "folder")];
  const asked: Record<string, string>[] = [];
  let old = false;
  const answer = (query: Record<string, string>) => everything.filter(item => (!query.drive || item.org_id === query.drive) && (!query.filter?.includes("is:image") || item.name.endsWith(".png")) && (!query.filter?.includes("after:") || !item.updated_at.startsWith("2020")));
  await page.route(/\/api\/v1\/entries(\?|$)/, route => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { items: answer({ drive: you, ...query }), next_cursor: null } });
  });
  await page.route("**/api/v1/search*", route => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    asked.push(query);
    if (old && (query.filter || query.drive)) return route.fulfill({ status: 400, json: { error: { code: "invalid_query", message: "The request could not be interpreted." } } });
    return route.fulfill({ json: { items: answer(old ? {} : query).map(item => ({ entry: item, score: 1, filename_match: true, content_hits: 0 })) } });
  });
  await page.goto("/files");
  const bars = page.getByRole("search"), rows = bars.getByRole("option"), field = page.getByRole("combobox", { name: "Search Briefcase" });
  const chip = (name: string) => bars.getByRole("button", { name: new RegExp(`^${name}:`) });
  await field.click();
  // Nothing typed: the latest pictures, yours and shared, and only files.
  await chip("Type").click();
  await page.getByRole("menuitemradio", { name: "Images" }).click();
  await expect(field).toBeFocused();
  await expect(rows).toHaveCount(3);
  await expect(bars.getByRole("group")).toHaveCount(2);
  expect(asked.at(-1)).toMatchObject({ filter: "is:image" });
  expect(asked.at(-1)).not.toHaveProperty("q");
  // One person's, by the pointer and the keyboard alike.
  await chip("Person").click();
  await page.getByRole("option", { name: /My Grace/ }).click();
  await expect(field).toBeFocused();
  await expect(rows).toContainText(["Trip beach.png", "Trip old.png"]);
  await expect(rows).toHaveCount(2);
  await field.press("Tab");
  await expect(chip("Type")).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitemradio", { name: "Any time" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitemradio", { name: "Today" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(chip("Changed")).toHaveAccessibleName("Changed: Today");
  await expect(rows).toHaveCount(1);
  // Words and filters together. No page or command joins them.
  await expect(field).toBeFocused();
  await page.keyboard.type("trip");
  await expect.poll(() => asked.at(-1)).toMatchObject({ q: "trip", drive: grace, filter: expect.stringMatching(/^is:image after:\d\d-\d\d-\d{4}$/) });
  await expect(rows).toHaveCount(1);
  await field.fill("zzzz");
  everything.splice(0);
  await field.fill("zzz");
  await expect(bars.getByText("Nothing matches “zzz” with these filters")).toBeVisible();
  await bars.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(chip("Type")).toHaveAccessibleName("Type: any");
  // The next menu opened while the last one is still closing stays open.
  for (let turn = 0; turn < 3; turn++) {
    await chip("Type").click();
    await page.getByRole("menuitemradio", { name: turn % 2 ? "Images" : "Documents" }).click();
    await chip("Person").click();
    await page.waitForTimeout(400);
    await expect(page.getByRole("option", { name: /My Grace/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(field).toBeFocused();
  }
  // Escape closes a menu first, then the search. It opens again without the last filters.
  await chip("Type").click();
  await page.getByRole("menuitemradio", { name: "Folders" }).click();
  await chip("Type").click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(chip("Type")).toHaveAccessibleName("Type: Folders");
  await field.press("Escape");
  await expect(chip("Type")).toHaveCount(0);
  await field.click();
  await expect(chip("Type")).toHaveAccessibleName("Type: any");
  // A click elsewhere closes the menu and the search.
  await chip("Changed").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.mouse.click(700, 960);
  await expect(page.getByRole("menu")).toHaveCount(0);

  // A service too old for filters is asked for the words alone, and what does not fit is left out here.
  old = true;
  everything.push(entry("Trip notes.md"), entry("Trip beach.png", grace));
  await page.goto("/settings");
  await page.keyboard.press("/");
  await chip("Type").click();
  await page.getByRole("menuitemradio", { name: "Images" }).click();
  await expect(field).toBeFocused();
  await page.keyboard.type("beach");
  await expect(rows).toContainText(["Trip beach.png"]);
  await expect(rows).toHaveCount(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/files");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search Briefcase" });
  await dialog.getByRole("button", { name: /^Type:/ }).click();
  await page.getByRole("menuitemradio", { name: "Documents" }).click();
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await expect(dialog.getByRole("option")).toContainText(["Trip notes.md"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("the bell opens notifications over any page, and old links still lead there", async ({ page }) => {
  let read = false;
  await page.route(/\/api\/v1\/notifications\/read$/, route => { read = true; return route.fulfill({ json: {} }); });
  await page.route(/\/api\/v1\/notifications$/, route => route.fulfill({ json: { unread_count: read ? 0 : 1, items: [{ id: "n1", kind: "access_granted", read, actor: null, created_at: new Date().toISOString(), subject: { entry_id: "e1", type: "file", name: "Plan.md", permanent_url: "http://127.0.0.1/x" } }] } }));
  const bell = page.getByRole("button", { name: "Notifications", exact: true });
  const panel = page.getByRole("dialog", { name: "Notifications" });
  await page.goto("/settings");
  await page.getByRole("button", { name: "Notifications, 1 unread" }).click();
  // Opening is reading: the number goes, and what was new stays under New until the bell closes.
  await expect(bell).toBeVisible();
  expect(read).toBe(true);
  await expect(panel.getByRole("region", { name: "New" }).getByRole("link", { name: /Plan\.md/ })).toBeVisible();
  await bell.click();
  await expect(panel).toBeHidden();
  await bell.click();
  await expect(panel.getByRole("link", { name: /Plan\.md/ })).toBeVisible();
  await expect(panel.getByRole("region", { name: "New" })).toHaveCount(0);
  await bell.click();
  await expect(panel).toBeHidden();
  await page.keyboard.press("8");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bell).toBeFocused();
  // From Search, once it has closed.
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search Briefcase" }).or(page.getByRole("searchbox")).first().fill("notifications");
  await page.getByRole("option", { name: /^Notifications/ }).click();
  await expect(panel).toBeVisible();
  await page.goto("/inbox");
  await expect(page).toHaveURL(/\/files$/);
  await expect(panel).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/files");
  await bell.click();
  await expect(panel).toBeInViewport({ ratio: 1 });
});

test("the bell names people from their profile, unfolds several files and answers someone new", async ({ page }) => {
  const at = new Date().toISOString();
  const shared = (id: string, name: string, actor: string, read = true, kind = "access_granted") => ({ id, kind, read, actor: { type: "carbon", id: actor }, created_at: at, subject: { entry_id: `e-${id}`, type: "file", name, permanent_url: `http://127.0.0.1/${id}` } });
  let waiting = true, asked = "";
  await page.route(/\/api\/v1\/notifications\/read$/, route => route.fulfill({ json: {} }));
  await page.route(/\/api\/v1\/notifications$/, route => route.fulfill({ json: { unread_count: 0, items: [shared("1", "One.png", "p1"), shared("2", "Two.png", "p1"), shared("3", "Gone.pdf", "p1", true, "access_revoked")] } }));
  // The people list knows this one by ID alone; their profile has the name.
  await page.route(/\/api\/v1\/recipients(\?|$)/, route => route.fulfill({ json: { items: [{ uuid: "p1", id: "c:lin", kind: "carbon", display_name: null, pfp_url: null }], contacts_status: "disconnected" } }));
  await page.route(/\/api\/v1\/recipients\/resolve/, route => route.fulfill({ json: { uuid: "p1", id: "c:lin", kind: "carbon", display_name: "Lin Chen", pfp_url: null } }));
  await page.route(/\/api\/.*share-review(\?|$)/, route => route.fulfill({ json: { items: waiting ? [{ id: "o1", name: "Budget.csv", type: "file", sender: { uuid: "u1", id: "c:new", kind: "carbon", display_name: "Newcomer", pfp_url: null }, access: ["read"], inherit: false, expires_at: null }] : [], allowed_senders: [], next_cursor: null } }));
  await page.route(/share-review\/o1$/, route => { waiting = false; asked = route.request().postData() ?? ""; return route.fulfill({ status: 204 }); });
  await page.goto("/settings");
  await page.getByRole("button", { name: "Notifications", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  const row = panel.getByRole("button", { name: /One\.png and 1 more/ });
  await expect(row).toContainText("Lin Chen · Now");
  const files = panel.locator("[inert]");
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(files).toHaveCSS("height", "0px");
  await row.click();
  await expect(files).toHaveCount(0);
  await expect(panel.getByRole("link", { name: "Two.png" })).toHaveAttribute("href", "/files?entry=e-2");
  // Access that was taken away leaves nothing to open.
  await expect(panel.getByRole("listitem").filter({ hasText: "Gone.pdf" })).toContainText("Lin Chen removed your access");
  await expect(panel.getByRole("link", { name: /Gone\.pdf/ })).toHaveCount(0);
  await expect(panel.getByRole("region", { name: "New" })).toContainText("Newcomer (c:new) wants to share this");
  await panel.getByRole("button", { name: "Accept Budget.csv" }).click();
  await expect(panel.getByRole("region", { name: "New" })).toHaveCount(0);
  expect(asked).toContain("accept");
  await expect(panel).toBeVisible();
});

test("shares waiting for review are at the top of Shared with me, and accepting one lists it", async ({ page }) => {
  const sender = { uuid: "u1", id: "c:new", kind: "carbon", display_name: "Newcomer", pfp_url: null };
  let waiting = true, lists = 0;
  await page.route(/\/api\/.*share-review(\?|$)/, route => route.fulfill({ json: { items: waiting ? [{ id: "o1", name: "Budget.csv", type: "file", sender, access: ["read"], inherit: false, expires_at: null }] : [], allowed_senders: [], next_cursor: null } }));
  await page.route(/share-review\/o1$/, route => { waiting = false; return route.fulfill({ status: 204 }); });
  page.on("request", sent => { if (/\/api\/v1\/shared/.test(sent.url())) lists++; });
  await page.goto("/share-review");
  await expect(page).toHaveURL(/\/shared$/);
  const section = page.getByRole("region", { name: "Waiting for review" });
  await expect(section).toContainText("Newcomer wants to share Budget.csv");
  const before = lists;
  await section.getByRole("button", { name: "Accept Budget.csv" }).click();
  await expect(section).toHaveCount(0);
  await expect.poll(() => lists).toBeGreaterThan(before);
});

test("keyboard focus is Silicon UI's outline on every kind of control", async ({ page }) => {
  await page.goto("/organizations/example");
  for (const [role, name] of [["button", "New"], ["link", "Recent"], ["tab", "People"], ["button", "Invite"]] as const) {
    const control = page.getByRole(role, { name }).first();
    await expect(control).toBeVisible();
    await page.keyboard.press("Tab");
    await control.focus();
    await expect(control).toHaveCSS("outline-width", "2px");
    await expect(control).toHaveCSS("outline-style", "solid");
    await expect(control).toHaveCSS("box-shadow", "none");
  }
});

test("a Silicon's files open its own Briefcase, and there is a way back", async ({ page, request }) => {
  await request.post(fixture + "/__mode", { data: { mode: "silicons" } });
  const bot = "10000000-0000-4000-8000-000000000102";
  const calls: string[] = [];
  page.on("request", sent => { if (sent.url().includes("/api/v1/")) calls.push(sent.url()); });
  await page.goto("/files");
  const nav = page.getByRole("navigation", { name: "Briefcase", exact: true });
  // Groups show no heading, and keep their names for screen readers.
  await expect(nav.getByText("People", { exact: true })).toBeHidden();
  await expect(nav.getByRole("list", { name: "People" })).toBeVisible();
  // Your own sidebar has only your pages. The account menu switches to a Silicon.
  await expect(nav.getByRole("link", { name: /^Bot \d/ })).toHaveCount(0);
  await expect(nav.getByRole("link").first()).toHaveText("My files");
  await page.getByRole("button", { name: "Account menu for Ada Lovelace" }).click();
  await page.getByRole("button", { name: /Bot 2/ }).click();

  // The same sidebar, as if the account had changed: every page, all of them about this Silicon.
  await expect(nav.getByRole("link")).toHaveText(["Back to my files", "Bot 2’s files", "Recent", "Shared with Bot 2", "Contacts", "Organizations", "Bin", "Settings"]);
  await expect(page.getByRole("button", { name: "Account menu, Bot 2’s Briefcase" })).toBeVisible();
  await expect(nav.locator('[aria-current="page"]')).toHaveText("Bot 2’s files");
  for (const name of ["Shared with Bot 2", "Recent", "Contacts", "Organizations", "Bin", "Settings"]) {
    await nav.getByRole("link", { name: new RegExp(`^${name}`) }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`drive=${bot}`));
    await expect(nav.locator('[aria-current="page"]')).toContainText(name);
    await expect(page.getByRole("main").getByRole("link", { name: "Bot 2’s files" }).or(page.getByRole("main").getByRole("button", { name: "Bot 2’s files" })).first()).toBeVisible();
  }
  for (const path of [`/v1/entries?drive=${bot}`, `/v1/bin?drive=${bot}`, `/v1/usage?drive=${bot}`, `/v1/accounts/${bot}/share-review`, `/v1/accounts/${bot}/notifications`, `/v1/accounts/${bot}/shared`, `/v1/accounts/${bot}/recipients`]) expect(calls.some(url => url.includes(path)), path).toBe(true);
  // What was shared with it is listed, and opens only when it is yours to open too.
  await nav.getByRole("link", { name: "Shared with Bot 2" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Launch plan" })).toContainText("Only Bot 2 can open this");
  await expect(page.getByRole("main").getByRole("link", { name: /Budget\.csv/ })).toBeVisible();
  // Its notifications can be read here, not marked read for it.
  await page.getByRole("button", { name: /^Notifications/ }).click();
  const bell = page.getByRole("dialog", { name: "Notifications" });
  await expect(bell).toContainText("Bot 2 will still see these as unread.");
  await expect(bell).toContainText("My Grace");
  await expect(bell.getByRole("listitem").last()).toContainText("Launch plan");
  await expect(bell.getByRole("button", { name: "Mark all read" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(bell).toBeHidden();
  // A page opened from its address starts in the same place.
  await page.reload();
  await expect(nav.getByRole("link").first()).toHaveText("Back to my files");

  // Uploading from any of its pages goes to its drive.
  await page.getByRole("button", { name: "Upload files", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Upload files" })).toContainText("si:bot2");
  await expect(page).toHaveURL(new RegExp(`/files\\?drive=${bot}`));
  await page.keyboard.press("Escape");

  // The account menu moves between them, and back to yours without signing in again.
  await page.getByRole("button", { name: "Account menu, Bot 2’s Briefcase" }).click();
  await page.getByRole("button", { name: /Bot 7/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Bot 7’s files" })).toBeVisible();
  await page.getByRole("button", { name: "Account menu, Bot 7’s Briefcase" }).click();
  await page.getByRole("button", { name: /Ada Lovelace/ }).last().click();
  await expect(page.getByRole("heading", { level: 1, name: "My files" })).toBeVisible();
  await expect(nav.getByRole("link").first()).toHaveText("My files");

  // My Silicons lists them all, and opens the same Briefcase.
  await nav.getByRole("link", { name: "My Silicons" }).click();
  // Each has its name, photo and storage, most first. One that shares no name shows its ID once.
  const list = page.getByRole("region", { name: "Silicons" }).getByRole("listitem");
  await expect(list).toHaveText([/Bot 2si:bot2.*13\.8 GB used/, /Bot 5/, /Bot 3/, /^\w?si:bot6260 MB used$/i, /Bot 7/, /Bot 1/, /Bot 4.*0 B used/]);
  await expect(list.first().locator("img")).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: /Bot 7/ }).click();
  await expect(nav.getByRole("link").first()).toHaveText("Back to my files");

  // On a phone the sheet holds the same Briefcase.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/bin?drive=${bot}`);
  const menu = await openSections(page);
  await expect(menu.getByRole("link", { name: "Back to my files" })).toBeVisible();
  await menu.getByRole("button", { name: "New folder", exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(page.getByRole("dialog", { name: "New Folder" })).toContainText("si:bot2");
});

test("the Bin lists where files were and restores them from the menu", async ({ page }) => {
  const entry = { id: "old", org_id: "10000000-0000-4000-8000-000000000001", parent_id: null, type: "file", name: "Old plan.txt", path: "Plans/2026/Old plan.txt", size: 20, content_type: "text/plain", permanent_url: "http://127.0.0.1:4190/c:ada.example/x", effective_access: ["read", "delete"], updated_at: "2026-12-01T00:00:00Z", deleted_at: "2026-12-20T00:00:00Z" };
  let restored = false;
  await page.route("**/api/v1/bin*", route => route.fulfill({ json: { items: restored ? [] : [entry], next_cursor: null } }));
  await page.route("**/api/v1/bin/old/restore", route => { restored = true; return route.fulfill({ json: { ...entry, deleted_at: null } }); });
  await page.goto("/bin");
  await page.getByRole("button", { name: "List", exact: true }).click();
  const table = page.getByRole("table", { name: "Bin" });
  await expect(table.getByRole("columnheader")).toHaveText([/Name/, /Location/, /Deleted/, /Size/, /Actions/]);
  await expect(table.locator("tbody tr")).toContainText([/Old plan.txt.*Plans \/ 2026/]);
  // It opens its details, not the lightbox, and they can restore it too.
  await page.getByRole("button", { name: "Old plan.txt", exact: true }).click();
  const details = page.getByRole("dialog", { name: "Old plan.txt" });
  await expect(details.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  await expect(details.getByText("Plans / 2026")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await page.getByRole("button", { name: "Actions for Old plan.txt" }).click();
  await expect(page.getByRole("dialog", { name: "Actions", exact: true }).locator("button, a")).toHaveText(["Restore", "View details"]);
  await page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "Restore" }).click();
  await expect(page.getByText("Nothing in the bin")).toBeVisible();
  await expect(page.getByText("Old plan.txt is back")).toBeVisible();
});

test("Apps is a system folder: first, named, and with nothing it cannot do", async ({ page }) => {
  const you = "10000000-0000-4000-8000-000000000001";
  const base = { org_id: you, parent_id: "10000000-0000-4000-8000-000000000005", permanent_url: "http://127.0.0.1:4190/x", created_at: "2026-11-02T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", content_type: null, size: null, self_destruct_at: null, deleted_at: null, owner: { type: "carbon", id: you }, origin_app_id: null as string | null, visibility: "full" };
  const system = (path: string, app: string | null) => ({ ...base, id: path, type: "folder", name: path.split("/").at(-1)!, path, origin_app_id: app, effective_access: ["read"] });
  const apps = system("apps", null), dm = system("apps/dm", "dm"), commit = system("apps/commit", "commit"), old = system("apps/old-app", "old-app");
  const mine = ["Accounts", "Zebra"].map(name => ({ ...base, id: name, type: "folder", name, path: name, effective_access: ["read", "write", "update", "delete", "manage_permissions"] }));
  const file = { ...base, id: "photo", type: "file", name: "Photo.png", path: "apps/dm/Photo.png", size: 2400, origin_app_id: "dm", effective_access: ["read", "write", "update", "delete", "manage_permissions"] };
  const brief = { ...file, id: "brief", name: "Brief.pdf", path: "Brief.pdf", origin_app_id: null };
  const all = [apps, dm, commit, old, ...mine, file, brief];
  await page.route("**/api/v1/entries*", route => { const query = new URL(route.request().url()).searchParams; const path = query.get("path") ?? ""; const items = query.get("filter") ? [file, brief] : path === "apps" ? [dm, commit, old] : path === "apps/dm" ? [file] : [mine[0], brief, apps, mine[1]]; return route.fulfill({ json: { items, next_cursor: null } }); });
  await page.route("**/api/v1/paths/**", route => { const path = decodeURIComponent(new URL(route.request().url()).pathname).split("/").slice(5).join("/"); return route.fulfill({ json: all.find(item => item.path === path) ?? mine[0] }); });
  await page.goto("/files");
  await page.getByRole("button", { name: "List", exact: true }).click();
  const rows = page.getByRole("table").locator("tbody tr");
  await expect(rows).toContainText([/^Apps/, /^Accounts/, /^Zebra/, /^Brief/]);
  // First whichever way the list is sorted, by text or by number.
  for (const [heading, last] of [["Name", "Zebra"], ["Size", ""]]) {
    const sort = page.getByRole("button", { name: `Sort by ${heading}` });
    await sort.click();
    await expect(page.locator("th[aria-sort=ascending]")).toContainText(heading);
    await expect(rows.first()).toContainText("Apps");
    if (last) await expect(rows.last()).toContainText(last);
    await sort.click();
    await expect(page.locator("th[aria-sort=descending]")).toContainText(heading);
    await expect(rows.first()).toContainText("Apps");
  }
  await page.getByRole("button", { name: "Actions for Apps", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Actions", exact: true }).locator("button, a")).toHaveText(["Open folder", "Copy link", "Download", "View details"]);
  await page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "View details" }).click();
  const details = page.getByRole("dialog", { name: "Apps", exact: true });
  await expect(details.getByText("Used by your apps")).toBeVisible();
  await expect(details.getByRole("link", { name: "Download" })).toBeVisible();
  await expect(details.getByRole("button", { name: "Share" })).toHaveCount(0);
  await expect(details.getByRole("heading", { name: "Who has access" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await rows.first().getByRole("button", { name: "Apps", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Apps" })).toBeVisible();
  await expect(page.getByText("Files your connected apps keep for you.")).toBeVisible();
  await page.getByRole("button", { name: "List", exact: true }).click();
  // Names come from Silicon Accounts. An app it does not know keeps its ID.
  await expect(rows).toContainText([/Silicon Commit/, /Silicon DM/, /old-app/]);
  await page.getByRole("button", { name: "Actions for Silicon DM", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Actions", exact: true }).locator("button, a")).toHaveText(["Open folder", "Copy link", "Download", "View details"]);
  await page.keyboard.press("Escape");
  await rows.filter({ hasText: "Silicon DM" }).getByRole("button", { name: "Silicon DM", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Silicon DM" })).toBeVisible();
  // What an app keeps is an ordinary file.
  await page.getByRole("button", { name: "Actions for Photo.png" }).click();
  await expect(page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "Share" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Actions", exact: true }).getByRole("button", { name: "Rename" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/recent");
  // Told by day, as cards and as a list. Recent keeps its own view.
  await page.getByRole("button", { name: "Grid", exact: true }).click();
  const older = page.getByRole("region", { name: /^(Last 30 days|Older)$/ });
  await expect(older.getByRole("listitem").filter({ hasText: "Photo.png" })).toContainText("Apps / Silicon DM");
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(rows.filter({ hasText: "Photo.png" })).toContainText("Apps / Silicon DM");
  // In the list, the folder a file is in is one click away.
  await expect(page.locator("th[scope=rowgroup]")).toHaveText([/^(Last 30 days|Older)$/]);
  await rows.filter({ hasText: "Photo.png" }).getByRole("link", { name: "Apps / Silicon DM" }).click();
  await expect(page).toHaveURL(/\/files\?path=apps%2Fdm$/);
  await expect(page.getByRole("heading", { level: 1, name: "Silicon DM" })).toBeVisible();
});

test("Settings says how much storage is used, without a limit", async ({ page }) => {
  await page.goto("/settings");
  const storage = page.getByRole("region", { name: "Storage" });
  const used = storage.getByRole("listitem").filter({ hasText: /^Used/ });
  await expect(used).toContainText("MB");
  await expect(used).not.toContainText(/ of |%/);
  await expect(storage.getByRole("listitem").filter({ hasText: "Uploads today" })).toContainText(" of ");
});

test("a missing page opens without errors of its own", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", message => { if (message.type() === "error" && !message.text().includes("404 (Not Found)")) errors.push(message.text()); });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/nowhere-here");
  await expect(page.getByRole("heading", { name: "This page doesn’t exist" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.waitForLoadState("networkidle");
  expect(errors).toEqual([]);
  // On a page the server draws, the boot script runs under the page's own nonce.
  const response = await page.goto("/files");
  const nonce = /'nonce-([^']+)'/.exec(response!.headers()["content-security-policy"]!)![1];
  expect(await response!.text()).toContain(`<script nonce="${nonce}" type="text/javascript">`);
  await expect(page.locator("html")).toHaveAttribute("data-js", "");
});
