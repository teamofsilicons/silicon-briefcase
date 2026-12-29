import assert from "node:assert/strict";
import { test } from "node:test";
import { fileFilterQuery } from "../lib/briefcase/file-filters";

const type = (value: string) => ({ id: "type", label: "Type", value });
const status = (value: string) => ({ id: "status", label: "Status", value });

test("drive filter labels map to the existing API predicates", () => {
  assert.equal(fileFilterQuery([type("Folders")]), "is:folder");
  assert.equal(fileFilterQuery([type("Images")]), "is:image");
  assert.equal(fileFilterQuery([type("Documents")]), "is:document");
  assert.equal(fileFilterQuery([status("Deleting soon")]), "is:self-destruct");
  assert.equal(fileFilterQuery([status("Sharing ends soon")]), "is:expiring");
});

test("type and status share one query regardless of selection order", () => {
  const chips = [status("Sharing ends soon"), type("Images")];
  assert.equal(fileFilterQuery(chips), "is:image is:expiring");
  assert.equal(fileFilterQuery(chips.toReversed()), "is:image is:expiring");
});

test("cleared or unrecognized options never become filter text", () => {
  assert.equal(fileFilterQuery([]), "");
  assert.equal(fileFilterQuery([type("is:folder"), status("Images")]), "");
  assert.equal(fileFilterQuery([type("Documents"), status("Unknown")]), "is:document");
});
