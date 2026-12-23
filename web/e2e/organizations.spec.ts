import { test, expect } from "@playwright/test";
import { seal } from "../lib/server/seal";
const secret = "briefcase-organizations-local-ui-test-secret-0000000000000000";
const fixture = "http://127.0.0.1:4191";
test.beforeEach(async ({ context, request }) => {
  await request.post(fixture + "/__reset");
  await context.addCookies([{ name: "briefcase_session", url: "http://127.0.0.1:4190", httpOnly: true, sameSite: "Lax", value: seal({ v: 1, at: "local-ui-access", rt: "local-ui-refresh", ae: Date.now() + 3_600_000, re: Date.now() + 7_200_000, scope: "email", acct: { uuid: "10000000-0000-4000-8000-000000000001", id: "c:ada.example", kind: "carbon", display_name: "Ada Lovelace", pfp_url: null, custodian: null } }, "session", secret) }]);
});

test("manage teams, team admins and organization admins within Briefcase", async ({ page, request }) => {
  await page.goto("/organizations/example");
  await expect(page.getByRole("heading", { name: "Example Studio" })).toBeVisible();
  await page.getByRole("button", { name: "Make Admin", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove Admin", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/organizations-admin.png", fullPage: true });
  await page.getByRole("tab", { name: "Teams", exact: true }).click();
  await page.getByRole("button", { name: "Create a Team", exact: true }).click();
  await page.getByLabel("Team name", { exact: true }).fill("Engineering");
  await page.getByLabel("Description", { exact: true }).fill("Build together");
  await page.getByRole("button", { name: "Create Team", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Engineering", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open team" }).first().click();
  await page.getByRole("combobox", { name: "Add an organization member" }).click();
  await page.getByRole("option", { name: /Grace Hopper/ }).click();
  await page.getByRole("button", { name: "Add to Team", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("Grace Hopper", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Make Team Admin", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove Team Admin", exact: true })).toHaveCount(2);
  const requests = await (await request.get(fixture + "/__requests")).json();
  expect(requests.map((r: { body: { action: string } }) => r.body.action)).toEqual(["admin_set", "team_create", "team_member_add", "team_admin_set"]);
  expect(requests.every((r: { key: string }) => r.key?.length > 10)).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "test-results/team-management-mobile.png" });
});

test("share a folder with a particular team and the whole organization", async ({ page, request }) => {
  await page.goto("/files?entry=10000000-0000-4000-8000-000000000004");
  await page.getByRole("tab", { name: "Sharing", exact: true }).click();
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
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(requests[0].body.inherit).toBe(true);
  expect(requests[0].body.principal.id).toBe("example/10000000-0000-4000-8000-000000000003");
});

test("personal accounts and service outages have actionable states", async ({ page, request }) => {
  await request.post(fixture + "/__mode", { data: { mode: "personal" } });
  await page.goto("/organizations");
  await expect(page.getByRole("heading", { name: "Bring your work account" })).toBeVisible();
  // Choosing an account is choosing an organization: the account menu's list is on the page, with a way to add one.
  await expect(page.getByRole("button", { name: "Add Work Account", exact: true })).toHaveCount(2);
  const accounts = page.getByRole("region", { name: "Your accounts" });
  await expect(accounts.getByText("Ada Lovelace", { exact: true })).toBeVisible();
  await expect(accounts.getByRole("button", { name: /Add another account/ })).toBeVisible();
  await request.post(fixture + "/__mode", { data: { mode: "outage" } });
  await page.reload();
  await expect(page.getByRole("button", { name: "Try Again", exact: true })).toBeVisible();
});

test("ordinary members cannot see admin controls; mobile layout stays within viewport", async ({ page, request }) => {
  await request.post(fixture + "/__mode", { data: { mode: "member" } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/organizations/example");
  await expect(page.getByRole("heading", { name: "People & access" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Make Admin", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Invite a member" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/organizations-mobile.png", fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: "test-results/organizations-desktop.png", fullPage: true });
});

test("My files separates root folders from sortable files and opens the selected folder", async ({ page }) => {
  const org_id = "10000000-0000-4000-8000-000000000001";
  const folder = {
    id: "10000000-0000-4000-8000-000000000004", org_id, parent_id: "10000000-0000-4000-8000-000000000005",
    type: "folder", name: "Design", path: "Design", updated_at: "2026-12-02T00:00:00Z", effective_access: ["read", "write"],
  };
  const file = { ...folder, type: "file", content_type: "text/plain" };
  const items = [
    { ...file, id: "notes", name: "Notes.txt", path: "Notes.txt", size: 20 },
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
  await expect(page.getByText("Example Studio · c:ada.example")).toBeVisible();
  const folders = page.getByRole("region", { name: /^Folders/ });
  await expect(folders.getByRole("listitem")).toHaveCount(1);
  const table = page.getByRole("table", { name: "Files in this folder" });
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(table.locator("tbody tr").first()).toContainText("Brief.txt");
  await table.getByRole("button", { name: "Sort by Size" }).click();
  await expect(table.locator("tbody tr").first()).toContainText("Notes.txt");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Grid", exact: true }).click();
  await expect(table).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Brief.txt/ })).toBeVisible();
  await folders.getByRole("button", { name: /^Design/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Design" })).toBeVisible();
  await expect(page.getByText("This folder is empty")).toBeVisible();
  await page.getByRole("button", { name: "New Folder", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Create in c:ada.example / Design");
});

test("My files offers a first upload in an empty drive and creates folders in that root", async ({ page }) => {
  await page.route("**/api/v1/entries*", route => route.fulfill({ json: { items: [], next_cursor: null } }));
  await page.goto("/files");
  await expect(page.getByText("No files yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose files" })).toBeVisible();
  await page.getByRole("button", { name: "New Folder", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Create in c:ada.example / My files");
  await page.getByRole("textbox", { name: "Folder name" }).fill("Sales");
  const created = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/api/v1/entries"));
  await page.getByRole("button", { name: "Create Folder", exact: true }).click();
  expect((await created).postDataJSON()).toMatchObject({ name: "Sales", parent_id: "10000000-0000-4000-8000-000000000005" });
});

test("compact navigation opens More on a direct link and preserves keyboard destinations", async ({ page }) => {
  await page.goto("/files");
  const nav = page.getByRole("navigation", { name: "Briefcase", exact: true });
  const more = nav.getByRole("button", { name: "More", exact: true });
  await expect(nav.getByRole("link")).toHaveCount(6);
  await more.press("Enter");
  await expect(nav.getByRole("link")).toHaveCount(10);
  await nav.getByRole("link", { name: "Organizations" }).click();
  await expect(page).toHaveURL(/\/organizations$/);
  await page.reload();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("link", { name: "Organizations" })).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("1");
  await expect(page.getByRole("heading", { name: "My files", exact: true })).toBeVisible();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Briefcase sections" }).click();
  const menu = page.getByRole("dialog", { name: "Briefcase sections" });
  await menu.getByRole("button", { name: "More", exact: true }).click();
  await menu.getByRole("link", { name: "Contacts" }).click();
  await expect(menu).toBeHidden();
  await expect(page).toHaveURL(/\/contacts$/);
});

test("compact search clears a miss in place, then retries only the failed next page", async ({ page }) => {
  const first = { id: "first", type: "file", name: "First.txt", path: "First.txt", size: 100, effective_access: ["read"] };
  let firstLoads = 0;
  let nextLoads = 0;
  await page.route("**/api/v1/search*", route => route.fulfill({ json: { items: [] } }));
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
  const search = page.getByRole("searchbox", { name: "Search files" });
  await search.fill("missing item");
  await search.press("Enter");
  await expect(page.getByText(/No results for “missing item”/)).toBeVisible();
  await page.getByRole("button", { name: "Clear Search", exact: true }).click();
  await expect(search).toBeFocused();
  await expect(file).toBeVisible();
  const before = firstLoads;
  await page.getByRole("button", { name: "Load More" }).click();
  const retry = page.getByRole("button", { name: "Retry loading more" });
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
  await expect(page.getByRole("button", { name: /^Details for Product-roadmap/ })).toBeVisible();

  const sidebar = page.getByRole("separator", { name: "Sidebar width" });
  await page.keyboard.press("Control+b");
  await expect(sidebar).toHaveAttribute("aria-valuetext", "Icons only");
  await page.keyboard.press("Control+b");
  await expect(sidebar).toHaveAttribute("aria-valuetext", /pixels$/);

  const filters = page.getByRole("group", { name: "Drive filters" });
  await filters.getByRole("button", { name: "Type: any" }).click();
  await page.getByRole("button", { name: "Images", exact: true }).click();
  await filters.getByRole("button", { name: "Status: any" }).click();
  const combined = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === "/api/v1/entries" && url.searchParams.get("filter") === "is:image is:expiring";
  });
  await page.getByRole("button", { name: "Expiring shares", exact: true }).click();
  await combined;
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await filters.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(filters.getByRole("button", { name: "Type: any" })).toBeVisible();
  await expect(filters.getByRole("button", { name: "Status: any" })).toBeVisible();

  await page.getByRole("button", { name: "Briefcase sections" }).click();
  const menu = page.getByRole("dialog", { name: "Briefcase sections" });
  await expect(menu.getByRole("button", { name: "Add another account" })).toBeAttached();
  await menu.getByRole("link", { name: "Shared with me" }).click();
  await expect(menu).toBeHidden();
  await expect(page.getByRole("heading", { name: "Shared with me", level: 1 })).toBeVisible();
});
