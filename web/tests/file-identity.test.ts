import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedPeople, viewerAccess } from "../lib/briefcase/file-identity";
import type { Account } from "../lib/briefcase/types";

const scout: Account = { uuid: "silicon-1", id: "si:scout", display_name: "Scout", kind: "silicon" };
const grace: Account = { uuid: "carbon-1", id: "c:grace", display_name: "Grace", kind: "carbon" };

test("the person who sends a file can differ from its drive owner", () => {
  assert.deepEqual(sharedPeople({ owner: scout, shared_by: [grace] }), [
    { account: scout, role: "Drive owner" },
    { account: grace, role: "Sender" },
  ]);
});

test("group roles by immutable account ID, even when names match or handles change", () => {
  const other = { ...grace, display_name: "Scout" };
  const owner = { ...scout, id: null };
  assert.deepEqual(sharedPeople({ owner, shared_by: [other, scout, other] }), [
    { account: owner, role: "Drive owner and sender" },
    { account: other, role: "Sender" },
  ]);
});

test("a missing or empty sender list gives no evidence of who sent the file", () => {
  const expected = [{ account: scout, role: "Drive owner" }];
  assert.deepEqual(sharedPeople({ owner: scout }), expected);
  assert.deepEqual(sharedPeople({ owner: scout, shared_by: [] }), expected);
});

test("folder add access and permission to change an existing entry are independent", () => {
  const folder = { type: "folder", visibility: "full" } as const;
  assert.equal(viewerAccess({ ...folder, effective_access: ["read", "write"] }), "View and download · Add files");
  assert.equal(viewerAccess({ ...folder, effective_access: ["update"] }), "Edit");
  assert.equal(viewerAccess({ ...folder, effective_access: ["read", "write", "update"] }), "View and download · Add files · Edit");
  assert.equal(viewerAccess({ ...folder, visibility: "traversal", effective_access: [] }), "Shared items only");
});

test("file capabilities never imply upload, edit or sharing rights from read alone", () => {
  const file = { type: "file", visibility: "full" } as const;
  assert.equal(viewerAccess({ ...file, effective_access: [] }), "No access");
  assert.equal(viewerAccess({ ...file, effective_access: ["read"] }), "View and download");
  assert.equal(viewerAccess({ ...file, effective_access: ["read", "update", "delete", "manage_permissions"] }),
    "View and download · Edit · Delete · Manage access");
});
