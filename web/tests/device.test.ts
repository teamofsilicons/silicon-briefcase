import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server";
import { GET as signIn } from "../app/auth/sign-in/route";
import { POST as device } from "../app/auth/device/route";
import { POST as signOut } from "../app/auth/sign-out/route";
import { GET as session } from "../app/auth/session/route";
import { readEnv } from "../lib/server/env";
import { readSession } from "../lib/server/session";
import { refreshSession } from "../lib/server/tokens";
import { applyTestEnv, json, mockFetch, TEST_ENV, tokenBody } from "./env";

const local = { NODE_ENV: "development", LOCAL_DEVICE_SIGN_IN: "1", APP_SECRET: undefined };
const origin = TEST_ENV.SILICON_BRIEFCASE_URL;
const host = new URL(origin).host;
const authorization = { user_code: "WDJB-MJHT", device_code: "sad_device_private", interval: 5, expires_in: 600 };
const request = (action: string, cookie = "", headers = {}) => new NextRequest(origin + "/auth/device", {
  method: "POST", headers: { host, origin, cookie, "X-Briefcase-Device": action, ...headers },
});
const idle = () => {};
let restore = idle;
beforeEach(() => applyTestEnv(local));
afterEach(() => { restore(); restore = idle; });

test("device sign-in needs opt-in, a local dev server and trusted service URLs", async () => {
  const env = { ...TEST_ENV, ...local };
  assert.equal(readEnv(env).appSecret, null);
  assert.throws(() => readEnv({ ...env, NODE_ENV: "production" }), /only available on the development server/);
  assert.throws(() => readEnv({ ...env, SILICON_BRIEFCASE_URL: "https://briefcase.example" }), /loopback SILICON_BRIEFCASE_URL/);
  assert.throws(() => readEnv({ ...env, SILICON_BRIEFCASE_BACKEND_URL: "http://api.example" }), /must use HTTPS/);
  assert.throws(() => readEnv({ ...env, LOCAL_DEVICE_SIGN_IN: undefined }), /APP_SECRET is not set/);
  assert.equal((await device(request("start", "", { origin: "https://other.example" }))).status, 403);
  assert.equal((await device(request("start", "", { host: "other.example" }))).status, 403);
  applyTestEnv();
  assert.equal((await device(request("start"))).status, 404);
});

test("local sign-in keeps the requested file path and rejects off-site destinations", async () => {
  for (const [target, expected] of [["/files?path=Work", "/files?path=Work"], ["//host.example", "/"]]) {
    const response = await signIn(new NextRequest(origin + "/auth/sign-in?return_to=" + encodeURIComponent(target), { headers: { host } }));
    const location = new URL(response.headers.get("location")!);
    assert.equal(location.origin, origin);
    assert.equal(location.pathname, "/sign-in/device");
    assert.equal(location.searchParams.get("return_to"), expected);
  }
});

test("device approval creates a browser session and refreshes and revokes it as Briefcase", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const replies = [
    json(200, authorization), json(400, { error: "authorization_pending" }), json(400, { error: "slow_down" }),
    json(200, tokenBody(1)), json(200, tokenBody(2)), json(200, { revoked: true }),
  ];
  const mock = mockFetch(() => replies.shift()!);
  restore = mock.restore;
  const start = await device(request("start"));
  assert.equal(start.status, 201);
  assert.deepEqual(await start.json(), { code: authorization.user_code, waitMs: 5000, expires: Date.now() + 600000 });
  const cookie = start.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=strict/i);
  assert.ok(!cookie.includes(authorization.device_code));
  const handle = cookie.split(";")[0];
  const poll = () => device(request(authorization.user_code, handle));
  assert.equal(mock.calls[0].url, TEST_ENV.SILICON_ACCOUNTS_BACKEND_URL + "/v1/device/authorize");
  assert.equal(JSON.parse(String(mock.calls[0].init.body)).client_id, "briefcase");
  assert.equal((await device(request(authorization.user_code))).status, 410);
  assert.equal((await device(request("AAAA-BBBB", handle))).status, 410);
  assert.equal((await poll()).status, 202);
  assert.equal(mock.calls.length, 1, "early or mismatched polls never reach Accounts");
  t.mock.timers.tick(5000);
  const parallel = await Promise.all([poll(), poll()]);
  assert.ok(parallel.every(response => response.status === 202));
  assert.equal(mock.calls.length, 2);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(mock.calls[1].init.body))), {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: authorization.device_code, client_id: "briefcase",
  });
  t.mock.timers.tick(5000);
  assert.deepEqual(await (await poll()).json(), { waitMs: 10000 });
  t.mock.timers.tick(10000);
  const complete = await poll();
  assert.deepEqual(await complete.json(), { signedIn: true });
  assert.equal((await poll()).status, 410);
  const signedIn = complete.cookies.get("briefcase_session")!;
  assert.ok(signedIn.httpOnly && !signedIn.value.includes("sar_refresh"));
  const cookies = "briefcase_session=" + signedIn.value;
  const check = new NextRequest(origin + "/auth/session", { headers: { cookie: cookies } });
  assert.equal((await (await session(check)).json()).signed_in, true);
  t.mock.timers.tick(1800000);
  const refreshed = await refreshSession(readSession(check)!, {});
  assert.ok(refreshed.ok && refreshed.session.rt === "sar_refresh_2");
  const logout = new NextRequest(origin + "/auth/sign-out", { method: "POST", headers: { origin, cookie: cookies } });
  assert.equal((await signOut(logout)).status, 204);
  assert.equal(mock.calls.at(-1)?.url, TEST_ENV.SILICON_ACCOUNTS_BACKEND_URL + "/v1/oauth/revoke");
  for (const call of mock.calls) assert.equal(new Headers(call.init.headers).has("Authorization"), false);
  for (const call of mock.calls.slice(1)) assert.equal(new URLSearchParams(String(call.init.body)).get("client_id"), "briefcase");
  assert.equal((await (await session(check)).json()).signed_in, false);
});

test("an expired or declined code does not issue a session", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const mock = mockFetch(url => url.endsWith("/authorize") ? json(200, authorization) : json(400, { error: "access_denied" }));
  restore = mock.restore;
  for (const [elapsed, status] of [[600000, 410], [5000, 403]]) {
    const start = await device(request("start"));
    const cookie = start.headers.get("set-cookie")!.split(";")[0];
    t.mock.timers.tick(elapsed);
    const result = await device(request(authorization.user_code, cookie));
    assert.equal(result.status, status);
    assert.equal(result.cookies.get("briefcase_session"), undefined);
    assert.equal((await device(request(authorization.user_code, cookie))).status, 410);
  }
  assert.equal(mock.calls.length, 3);
});
