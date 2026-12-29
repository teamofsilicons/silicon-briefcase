import assert from "node:assert/strict";
import { test } from "node:test";
import { clearName, dayGroup, nameParts, saidDate } from "../lib/briefcase/file-names";

test("only an app's own code is left out of a name", () => {
  assert.equal(clearName("20261211-034021-jl8add-zap-led-1080.png"), "zap-led-1080.png");
  assert.equal(clearName("e0caf7c47523f0c84aeebb0d-Screenshot.png"), "Screenshot.png");
  for (const name of ["20261211-report.pdf", "2026-12-11 notes.md", "deadbeef-notes.txt", "20261211-034021-jl8add-"]) assert.equal(clearName(name), name);
});
test("a long name keeps its end and its type", () => {
  assert.deepEqual(nameParts("Notes.md"), ["Notes.md", ""]);
  assert.deepEqual(nameParts("Screenshot 2026-12-22 at 10.36.45 AM.png"), ["Screenshot 2026-12-22 at ", "10.36.45 AM.png"]);
  assert.deepEqual(nameParts("silicon-cube-glance-idle.mp4"), ["silicon-cube-", "glance-idle.mp4"]);
  assert.deepEqual(nameParts("Screenshot 2026-12-23 at 9.06.31 AM.png"), ["Screenshot 2026-12-23 at ", "9.06.31 AM.png"]);
});
test("dates are said the way people say them", () => {
  const now = new Date(2026, 11, 25, 10, 0);
  const at = (...parts: [number, number, number, number]) => new Date(...parts).toISOString();
  assert.match(saidDate(at(2026, 11, 25, 9), now), /9/);
  assert.equal(saidDate(at(2026, 11, 24, 23), now), "Yesterday");
  assert.doesNotMatch(saidDate(at(2026, 11, 5, 9), now), /2026/);
  assert.match(saidDate(at(2025, 11, 5, 9), now), /2025/);
  assert.deepEqual([25, 24, 20, 1].map(day => dayGroup(at(2026, 11, day, 9), now)), ["Today", "Yesterday", "Last 7 days", "Last 30 days"]);
});
