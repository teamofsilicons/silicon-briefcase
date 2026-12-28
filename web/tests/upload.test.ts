/**
 * Sending files: which route a file takes (this site, storage, or the service with a ticket), and the loop that sends a large one straight to storage in parts (resumed,
 * refused, cancelled, given up), with the service and the storage replaced by a recording fetch and XMLHttpRequest.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { RELAYED_FILE, uploadFile } from "../lib/client/upload";
import { ApiError } from "../lib/errors";
import { json, mockFetch } from "./env";

const PART = 8 * 1024 * 1024;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

interface Put {
  url: string;
  headers: Record<string, string>;
  credentials: boolean;
  body: Blob;
}

/** Storage: what it holds by part number, every request it got, and what it does with the next one. */
let held: Map<number, string>;
let puts: Put[];
let answer: (part: number) => number | "lost" | "never";
let open: number;
let mostOpen: number;

class FakeXhr {
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  onloadend?: () => void;
  withCredentials = false;
  status = 0;
  responseText = "";
  private url = "";
  private headers: Record<string, string> = {};
  private over = false;
  open(_method: string, url: string) { this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  getAllResponseHeaders() { return ""; }
  abort() { this.end(() => this.onabort?.()); }
  send(body: Blob | FormData) { void this.run(body); }
  private end(tell: () => void) {
    if (this.over) return;
    this.over = true;
    open -= 1;
    tell();
    this.onloadend?.();
  }
  private async run(body: Blob | FormData) {
    open += 1;
    mostOpen = Math.max(mostOpen, open);
    if (body instanceof FormData) {
      ordinary.push({ url: this.url, ticket: this.headers["X-Briefcase-Upload-Ticket"], credentials: this.withCredentials, key: this.headers["Idempotency-Key"]!, fields: Object.fromEntries([...body].filter(([name]) => name !== "file")) });
      this.status = ordinaryStatus;
      return this.end(() => ordinaryStatus ? this.onload?.() : this.onerror?.());
    }
    puts.push({ url: this.url, headers: this.headers, credentials: this.withCredentials, body });
    const part = Number(new URL(this.url).searchParams.get("partNumber"));
    this.upload.onprogress?.({ lengthComputable: true, loaded: body.size / 2, total: body.size });
    const status = answer(part);
    if (status === "never") return;
    const digest = hash(new Uint8Array(await body.arrayBuffer()));
    if (status === "lost") return this.end(() => this.onerror?.());
    this.upload.onprogress?.({ lengthComputable: true, loaded: body.size, total: body.size });
    if (status === 200) held.set(part, digest);
    this.status = status;
    this.end(() => this.onload?.());
  }
}

let ordinary: { url: string; ticket: string | undefined; credentials: boolean; key: string; fields: Record<string, unknown> }[];
/** What a file sent with a ticket looks like: straight to the service, without cookies. */
const ticketed = (key: string, fields: Record<string, unknown> = {}) => ({ url: "https://backend.test/api/v1/uploads", ticket: "sealed", credentials: false, key, fields });
let ordinaryStatus: number;
let tickets: number;
const realXhr = globalThis.XMLHttpRequest;
const realTimeout = globalThis.setTimeout;
let restore: () => void = () => undefined;

beforeEach(() => {
  held = new Map();
  puts = [];
  ordinary = [];
  ordinaryStatus = 201;
  tickets = 0;
  answer = () => 200;
  open = mostOpen = 0;
  globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  // The pauses between rounds pass at once.
  globalThis.setTimeout = ((task: () => void) => realTimeout(task, 0)) as typeof setTimeout;
});
afterEach(() => {
  restore();
  globalThis.XMLHttpRequest = realXhr;
  globalThis.setTimeout = realTimeout;
});

/** The service: 202 with the parts storage does not hold as promised, 201 once it holds them all. */
function service(before: (call: number) => Response | Promise<Response> | null = () => null) {
  const mock = mockFetch(async (_url, init) => {
    init.signal?.throwIfAborted();
    if (_url === "/api/v1/uploads/tickets") {
      tickets += 1;
      mock.calls.pop();
      return json(201, { ticket: "sealed", url: "https://backend.test/api/v1/uploads", expires_at: "2027-01-01T00:00:00Z" });
    }
    const early = before(mock.calls.length);
    if (early) return early;
    const { part_sha256 } = JSON.parse(String(init.body)) as { part_sha256: string[] };
    const parts = part_sha256.flatMap((sha256, index) => held.get(index + 1) === sha256 ? [] : [{ part_number: index + 1, url: `https://bucket.test/film?partNumber=${index + 1}&call=${mock.calls.length}`, headers: { "x-amz-checksum-sha256": sha256 } }]);
    return parts.length ? json(202, { upload_id: "u", part_size: PART, part_count: part_sha256.length, expires_at: "2027-01-01T00:00:00Z", parts }) : json(201, { id: "entry", name: "film.mp4" });
  });
  restore = mock.restore;
  return mock.calls;
}

/** A file whose parts all differ. */
function film(parts: number, last = 1000) {
  const bytes = new Uint8Array((parts - 1) * PART + last);
  for (let part = 0; part < parts; part++) bytes.fill(part + 1, part * PART);
  return { bytes, file: new File([bytes], "film.mp4", { type: "video/mp4" }) };
}

const partsSent = () => puts.map(put => Number(new URL(put.url).searchParams.get("partNumber")));

test("a large file goes to storage in parts: hashed, a few at a time, with exactly the listed headers", async () => {
  const calls = service();
  const { bytes, file } = film(9);
  const progress: number[] = [];
  await uploadFile(file, { parent_id: "folder", self_destruct_minutes: 60 }, { direct: true, signal: new AbortController().signal, idempotencyKey: "key-1", onUploadProgress: sent => progress.push(sent) });

  assert.deepEqual(calls.map(call => [call.url, new Headers(call.init.headers).get("Idempotency-Key")]), [["/api/v1/uploads/direct", "direct-key-1"], ["/api/v1/uploads/direct", "direct-key-1"]]);
  assert.equal(calls[0]!.init.body, calls[1]!.init.body, "the same call is repeated");
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), {
    parent_id: "folder", self_destruct_minutes: 60, name: "film.mp4", content_type: "video/mp4", size: bytes.length, sha256: hash(bytes),
    part_sha256: Array.from({ length: 9 }, (_, part) => hash(bytes.subarray(part * PART, (part + 1) * PART))),
  });
  assert.deepEqual(partsSent(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(mostOpen, 6);
  assert.deepEqual(puts[8]!.headers, { "x-amz-checksum-sha256": hash(bytes.subarray(8 * PART)) });
  assert.ok(puts.every(put => !put.credentials && put.body.type === ""), "no cookies, and no Content-Type of the browser's own");
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((sent, index) => sent >= (progress[index - 1] ?? 0) && sent <= 1), "progress never runs backwards or past the end");
  assert.equal(ordinary.length, 0);
});

test("only what storage does not hold is sent: after a failed part, a lost connection, and on a retry", async () => {
  const { bytes, file } = film(3);
  held.set(1, hash(bytes.subarray(0, PART)));
  // The first call finds no connection; then part 2 is refused once.
  const calls = service(call => call === 1 ? Promise.reject(new TypeError("fetch failed")) : null);
  let refused = false;
  answer = part => part === 2 && !refused ? (refused = true, 403) : 200;
  const progress: number[] = [];
  await uploadFile(file, {}, { direct: true, signal: new AbortController().signal, idempotencyKey: "key-2", onUploadProgress: sent => progress.push(sent) });
  assert.deepEqual(partsSent(), [2, 3, 2]);
  assert.equal(calls.length, 4);
  assert.equal(progress[0], PART / bytes.length, "what storage already holds counts as sent");
  assert.notEqual(new URL(puts[0]!.url).searchParams.get("call"), new URL(puts[2]!.url).searchParams.get("call"), "a fresh link each round");
});

test("an upload that gets nowhere gives up, and an error of the service itself ends it at once", async () => {
  let calls = service();
  answer = () => "lost";
  const { bytes, file } = film(2);
  held.set(1, hash(bytes.subarray(0, PART)));
  const send = () => uploadFile(file, {}, { direct: true, signal: new AbortController().signal, idempotencyKey: "key-3", onUploadProgress: () => undefined });
  await assert.rejects(send(), (error: ApiError) => error.code === "network_error" && /Only what is missing is sent/.test(error.hint!));
  assert.equal(calls.length, 5);
  restore();
  calls = service(() => json(507, { error: { code: "storage_full", message: "This drive is full." } }));
  await assert.rejects(send(), (error: ApiError) => error.code === "storage_full");
  assert.equal(calls.length, 1);
});

test("where storage cannot be reached at all, the file goes to the service itself", async () => {
  const calls = service();
  answer = () => "lost";
  const { file } = film(2);
  const send = () => uploadFile(file, {}, { direct: true, signal: new AbortController().signal, idempotencyKey: "key-7", onUploadProgress: () => undefined });
  await send();
  assert.deepEqual(ordinary, [ticketed("key-7")]);
  const asked = calls.length;
  await send();
  assert.equal(calls.length, asked, "a retry does not try storage again");
});

test("a call whose answer was lost is waited for", async () => {
  const lostAnswer = () => json(504, { error: { code: "timeout", message: "Too slow." } });
  const busy = () => json(409, { error: { code: "metadata_conflict", message: "Still storing." } });
  const calls = service(call => call === 2 ? lostAnswer() : call === 3 ? busy() : null);
  await uploadFile(film(2).file, {}, { direct: true, signal: new AbortController().signal, idempotencyKey: "key-8", onUploadProgress: () => undefined });
  assert.equal(calls.length, 4);
});

test("a drive in its owner's own bucket takes the ordinary route, under another key, and so does its retry", async () => {
  const calls = service(() => json(409, { error: { code: "direct_upload_unavailable", message: "This drive takes no direct uploads." } }));
  const { file } = film(2);
  const send = () => uploadFile(file, { drive: "c:ada", self_destruct_minutes: 5 }, { direct: true, signal: new AbortController().signal, idempotencyKey: "key-4", onUploadProgress: () => undefined });
  ordinaryStatus = 502;
  await assert.rejects(send());
  ordinaryStatus = 201;
  await send();
  assert.equal(calls.length, 1, "asked once");
  assert.equal(tickets, 2, "a ticket for each try");
  assert.deepEqual(ordinary, Array(2).fill(ticketed("key-4", { drive: "c:ada", self_destruct_minutes: "5" })));
  assert.equal(puts.length, 0);
});

test("this site relays what its host takes, and everything larger goes to the service with a ticket", async () => {
  const calls = service();
  const options = { signal: new AbortController().signal, idempotencyKey: "key-5", onUploadProgress: () => undefined };
  const file = (size: number) => new File([new Uint8Array(size)], "file.bin");
  await uploadFile(file(RELAYED_FILE), {}, { ...options, direct: true });
  assert.deepEqual(ordinary, [{ url: "/api/v1/uploads", ticket: undefined, credentials: false, key: "key-5", fields: {} }]);
  assert.equal(tickets, 0);
  await uploadFile(file(RELAYED_FILE + 1), {}, { ...options, direct: true });
  await uploadFile(film(2).file, {}, { ...options, direct: false });
  assert.deepEqual(ordinary.slice(1), [ticketed("key-5"), ticketed("key-5")]);
  assert.equal(calls.length + puts.length, 0);
});

test("a refused or unreachable ticketed upload says so", async () => {
  service();
  const send = () => uploadFile(film(1, RELAYED_FILE + 1).file, {}, { direct: false, signal: new AbortController().signal, idempotencyKey: "key-9", onUploadProgress: () => undefined });
  ordinaryStatus = 413;
  await assert.rejects(send(), (error: ApiError) => error.status === 413 && error.path === "/v1/uploads");
  ordinaryStatus = 0;
  await assert.rejects(send(), (error: ApiError) => error.code === "network_error" && /Could not reach Briefcase/.test(error.message));
});

test("cancelling stops the parts on their way, the ones waiting, and the calls", async () => {
  const calls = service();
  const abort = new AbortController();
  answer = () => {
    if (puts.length === 6) queueMicrotask(() => abort.abort());
    return "never";
  };
  await assert.rejects(uploadFile(film(9).file, {}, { direct: true, signal: abort.signal, idempotencyKey: "key-6", onUploadProgress: () => undefined }), (error: ApiError) => error.code === "aborted");
  assert.equal(open, 0, "every request was aborted");
  assert.equal(puts.length, 6);
  assert.equal(calls.length, 2, "nothing is asked again: fetch refuses the second call, whose signal is aborted");
});

test("cancelling while the file is still being read sends nothing", async () => {
  const calls = service();
  const abort = new AbortController();
  const sending = uploadFile(film(2).file, {}, { direct: true, signal: abort.signal, idempotencyKey: "key-7", onUploadProgress: () => undefined });
  abort.abort();
  await assert.rejects(sending, (error: ApiError) => error.code === "aborted");
  assert.equal(calls.length, 0);
});
