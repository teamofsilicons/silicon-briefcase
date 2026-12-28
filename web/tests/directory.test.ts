import assert from "node:assert/strict";
import { test } from "node:test";
import { appConfig } from "../lib/app.config";
import { appIn, creationParent, directoryGroups, driveContext, fileHref, fileLocation, placeNames, resolveDrive, siliconLine, siliconName, systemFolder } from "../lib/briefcase/directory";
import type { Drive } from "../lib/briefcase/types";

const own: Drive = {
  owner: { uuid: "maya", id: "c:maya", kind: "carbon" },
  relation: "own", root_id: "maya-root", permanent_url: "/c:maya",
};
const managed: Drive = {
  owner: { uuid: "scout", id: "si:scout", display_name: "Scout", kind: "silicon" },
  relation: "custodial", root_id: "scout-root", permanent_url: "/si:scout",
};

test("My files is the signed-in home for personal and work accounts", () => {
  assert.equal(appConfig.home, "/files");
  assert.deepEqual(driveContext(own, false, false), {
    title: "My files", label: "Personal drive", account: "c:maya",
  });
  assert.deepEqual(driveContext(own, false, true, "Studio"), {
    title: "My files", label: "Studio", account: "c:maya",
  });
  assert.equal(driveContext(undefined, false, true).label, "Work drive");
});

test("a Silicon without a name shows its ID once", () => {
  assert.equal(siliconLine(managed), "si:scout");
  const unnamed: Drive = { ...managed, owner: { ...managed.owner, display_name: undefined } };
  assert.equal(siliconName(unnamed), "si:scout");
  assert.equal(siliconLine(unnamed), undefined);
});

test("a managed drive and a folder shared by a Silicon have different navigation contexts", () => {
  assert.deepEqual(driveContext(managed, false, false), {
    title: "Scout’s files", label: "Managed drive", account: "si:scout",
  });
  assert.deepEqual(driveContext(undefined, true, true, "Studio"), {
    title: "Shared with me", label: "Shared folder", account: null,
  });
});

test("group all loaded entries by kind and natural name without changing the service order", () => {
  const entries = [
    { type: "file", name: "Draft 10.md" }, { type: "folder", name: "sales" },
    { type: "folder", name: "Design" }, { type: "file", name: "draft 2.md" },
  ] as const;
  const loaded = [...entries];
  const { folders, files } = directoryGroups(loaded);
  assert.deepEqual(folders, [entries[2], entries[1]]);
  assert.deepEqual(files, [entries[3], entries[0]]);
  assert.deepEqual(loaded, entries);
  assert.deepEqual(directoryGroups([]), { folders: [], files: [] });
});

test("root creation requires a resolved drive and uses its own root", () => {
  assert.equal(creationParent(own, ""), "maya-root");
  assert.equal(creationParent(managed, ""), "scout-root");
  assert.equal(creationParent(undefined, ""), undefined);
});

test("loading, read-only and edit-only folders cannot redirect uploads to the root", () => {
  assert.equal(creationParent(own, "Sales"), undefined);
  for (const effective_access of [["read"], ["read", "update"], []]) {
    assert.equal(creationParent(own, "Sales", { id: "sales", effective_access }), undefined);
  }
  const shared = { id: "sales", effective_access: ["read", "write"] };
  assert.equal(creationParent(undefined, "Sales", shared), "sales");
  assert.equal(creationParent(managed, "Sales", shared), "sales");
});

test("My files, My Silicons and Shared with me follow the drive when opening a folder", () => {
  const section = (drive: string, drives?: Drive[]) => resolveDrive(drives, drive, "maya", "c:maya").section;
  assert.equal(section(""), "/files");
  assert.equal(section("maya"), "/files");
  assert.equal(section("c:maya"), "/files");
  assert.equal(section("scout"), null);
  assert.equal(section("si:scout", [own, managed]), "/silicons");
  assert.equal(section("scout", [own, managed]), "/silicons");
  assert.equal(section("scout", [own]), "/shared");
  assert.equal(section("c:grace", [own, managed]), "/shared");
  assert.equal(resolveDrive([managed, own], "", "maya").active, own);
});

test("compact navigation keeps the existing number keys and all destinations", () => {
  assert.deepEqual(appConfig.nav.filter(item => !item.secondary).map(item => item.href),
    ["/files", "/shared", "/recent", "/silicons", "/bin"]);
  assert.deepEqual(appConfig.nav.filter(item => item.secondary).map(item => item.href),
    ["/contacts", "/organizations", "/settings"]);
  const keys = appConfig.nav.filter(item => item.shortcut);
  // 8 opens the notifications bell (app-shell.tsx).
  assert.equal(keys.length, 8);
  assert.deepEqual(Object.fromEntries(keys.map(item => [item.shortcut, item.href])), {
    1: "/files", 2: "/shared", 3: "/contacts", 4: "/recent", 5: "/organizations",
    6: "/silicons", 7: "/bin", 9: "/settings",
  });
});

test("a search result says where it is and opens there", () => {
  const drives = [own, managed];
  const file = { id: "f1", type: "file" as const, org_id: "maya", path: "Work/Plans/Budget.pdf" };
  assert.equal(fileLocation(file, drives), "My files / Work/Plans");
  assert.equal(fileHref(file, drives), "/files?path=Work%2FPlans&entry=f1");
  assert.equal(fileHref({ ...file, type: "folder", path: "Work/Plans" }, drives), "/files?path=Work%2FPlans");
  assert.equal(fileHref({ ...file, org_id: "scout", path: "Notes.md" }, drives), "/files?drive=scout&entry=f1");
  // Someone else's file: its folder may be closed to you, so only the drive and the file are named.
  const shared = { ...file, org_id: "ada" };
  assert.equal(fileLocation(shared, drives), "Shared with me / Work/Plans");
  assert.equal(fileHref(shared, drives), "/files?drive=ada&entry=f1");
  // Drives not loaded yet: no wrong name for the place.
  assert.equal(fileLocation(file, undefined), "Work/Plans");
});

test("only Apps and each app's own folder are system folders", () => {
  assert.equal(systemFolder({ type: "folder", path: "apps" }), "apps");
  assert.equal(systemFolder({ type: "folder", path: "apps/dm" }), "app");
  assert.equal(systemFolder({ type: "folder", path: "apps/dm/Photos" }), null);
  assert.equal(systemFolder({ type: "file", path: "apps" }), null);
  assert.equal(systemFolder({ type: "folder", path: "Work/apps" }), null);
  assert.equal(appIn("apps/dm/Photos"), "dm");
  assert.equal(appIn("Work/apps/dm"), null);
  assert.deepEqual(placeNames("apps/dm/apps/x", () => "Silicon DM"), ["Apps", "Silicon DM", "apps", "x"]);
  assert.deepEqual(placeNames("Work/apps"), ["Work", "apps"]);
});
