import assert from "node:assert/strict";
import { test } from "node:test";
import { fileKind } from "../lib/briefcase/file-kinds";

test("a file's kind comes from its ending, then from its type", () => {
  const kind = (name: string, content_type: string | null = null) => fileKind({ type: "file", name, content_type });
  assert.deepEqual(["Shot.PNG", "a.mp4", "Plan.pdf", "notes.md", "config.json", "deploy.sh", "logo.psd", "Mac.dmg", "invite.ics"].map(name => kind(name)),
    ["image", "video", "document", "note", "data", "script", "design", "installer", "calendar"]);
  assert.equal(kind("index.ts", "video/mp2t"), "code");
  assert.equal(kind("Untitled", "image/png"), "image");
  assert.equal(kind("LICENSE", "text/plain"), "note");
  assert.equal(kind("LICENSE"), "file");
  assert.equal(fileKind({ type: "folder", name: "a.zip", content_type: null }), "folder");
});
