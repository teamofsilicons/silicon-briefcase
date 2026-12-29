/** A loopback development client for Silicon Accounts' device grant. Only an opaque handle goes in the cookie. */
import type { NextRequest } from "next/server";
import { appConfig } from "@/lib/app.config";
import { finishSignIn } from "@/lib/server/accounts";
import { secureCookies, serverEnv } from "@/lib/server/env";
import { refreshStore, stateKey, type RefreshStore } from "@/lib/server/refresh-store";
import { json } from "@/lib/server/responses";
import { clientHeaders, randomToken, s256, sameOriginProblem, SIGNIN_TTL_MS } from "@/lib/server/session";
import { exchangeDevice } from "@/lib/server/tokens";

interface Challenge {
  code: string;
  deviceCode: string;
  expires: number;
  interval: number;
  nextPoll: number;
}

const cookie = "briefcase_device";
const keyFor = (id: string) => stateKey("device", s256(id));
const waiting = (waitMs: number) => json(202, { waitMs });
const expired = () => json(410, { error: "expired_token" });

async function start(request: NextRequest, store: RefreshStore) {
  const env = serverEnv();
  const reply = await fetch(`${env.accountsBackendUrl}/v1/device/authorize`, {
    method: "POST",
    headers: { ...clientHeaders(request), "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ client_id: env.appId, client_label: "Briefcase on localhost", scope: appConfig.signIn.scopes.join(" ") }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  const data = await reply.json();
  if (!reply.ok) {
    const reason = data?.error?.code ?? data?.error;
    if (reason === "unauthorized_client") return json(403, { error: "unauthorized_client" });
    if (reply.status === 429) return json(429, { error: "rate_limited" });
    return json(502, { error: "start_failed" });
  }
  if (!data || typeof data.device_code !== "string" || !data.device_code ||
    typeof data.user_code !== "string" || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(data.user_code) ||
    !Number.isSafeInteger(data.expires_in) || data.expires_in < 1) return json(502, { error: "start_failed" });

  const now = Date.now();
  const lifetime = Math.min(data.expires_in * 1000, SIGNIN_TTL_MS);
  const interval = Number.isSafeInteger(data.interval) && data.interval > 0 ? data.interval * 1000 : 5000;
  const id = randomToken();
  const challenge: Challenge = {
    deviceCode: data.device_code, code: data.user_code, expires: now + lifetime, interval, nextPoll: now + interval,
  };
  if (!await store.write(keyFor(id), null, challenge, challenge.expires)) return json(503, { error: "start_failed" });

  return json(201, { code: challenge.code, waitMs: interval, expires: challenge.expires }, response => {
    response.cookies.set(cookie, id, { httpOnly: true, secure: secureCookies(env), sameSite: "strict", path: "/auth/device", maxAge: lifetime / 1000 });
  });
}

async function poll(request: NextRequest, store: RefreshStore, code: string) {
  const id = request.cookies.get(cookie)?.value;
  if (!id) return expired();
  const key = keyFor(id);
  const entry = await store.read<Challenge>(key);
  const now = Date.now();
  // A tab with an older code cannot finish a newer sign-in on the same browser.
  if (!entry || entry.value.code !== code || entry.value.expires <= now) return expired();
  const challenge = entry.value;
  if (now < challenge.nextPoll) return waiting(challenge.nextPoll - now);

  // Claim this poll before contacting Accounts, including across reloads and concurrent tabs.
  const claimed = { ...challenge, nextPoll: now + 25_000 };
  if (!await store.write(key, entry.version, claimed, challenge.expires)) return waiting(challenge.interval);
  const result = await exchangeDevice(challenge.deviceCode, clientHeaders(request));
  if (!result.ok && ["authorization_pending", "slow_down", "accounts_unreachable"].includes(result.error)) {
    let interval = challenge.interval;
    if (result.error === "slow_down") interval += 5000;
    if (result.error === "accounts_unreachable") interval *= 2;
    const nextPoll = Date.now() + interval;
    if (!await store.write(key, entry.version + 1, { ...challenge, interval, nextPoll }, challenge.expires)) return expired();
    return waiting(interval);
  }

  await store.write(key, entry.version + 1, { expires: 0 }, now);
  const response = result.ok ? json(200, { signedIn: true })
    : result.error === "access_denied" ? json(403, { error: "access_denied" })
    : ["expired_token", "invalid_grant"].includes(result.error) ? expired()
    : json(502, { error: "exchange_failed" });
  response.cookies.set(cookie, "", { httpOnly: true, secure: secureCookies(), sameSite: "strict", path: "/auth/device", maxAge: 0 });
  if (result.ok) await finishSignIn(request, response, result.session);
  return response;
}

export async function POST(request: NextRequest) {
  const env = serverEnv();
  if (!env.deviceSignIn) return json(404, { error: "unavailable" });
  if (sameOriginProblem(request) || request.headers.get("origin") !== env.publicUrl ||
      request.headers.get("host") !== new URL(env.publicUrl).host) return json(403, { error: "cross_site_request" });
  const action = request.headers.get("X-Briefcase-Device");
  if (!action) return json(400, { error: "missing_action" });
  try {
    const store = await refreshStore();
    return action === "start" ? await start(request, store) : await poll(request, store, action);
  } catch {
    return json(503, { error: "unavailable" });
  }
}
