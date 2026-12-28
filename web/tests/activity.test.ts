import assert from "node:assert/strict";
import { test } from "node:test";
import { activityTitle, activityWords } from "../lib/briefcase/activity";

test("activity is said in words, never as the service's action names", () => {
  assert.equal(activityWords("entry.content_read.v1"), "opened it");
  assert.equal(activityTitle("entry.version_created.v1"), "Saved a new version");
  assert.equal(activityTitle("entry.something_new.v2"), "Something new");
  assert.equal(activityTitle(undefined), "Changed it");
});
