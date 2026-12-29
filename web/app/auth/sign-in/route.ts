/**
 * GET /auth/sign-in?return_to=/items: starts signing a Carbon in. A fresh state and PKCE verifier are sealed into a
 * short-lived httpOnly cookie (up to three at once, for three tabs), and the browser goes to the hosted sign-in:
 *
 *   {the hosted sign-in}?app_id=…&redirect_uri={SILICON_BRIEFCASE_URL}/auth/callback&response_type=code&scope=…&state=…
 *     &code_challenge=…&code_challenge_method=S256
 *
 * `prompt=login|select_account` and `intent=signup` pass through. A request that reached this site under another host
 * than SILICON_BRIEFCASE_URL's (127.0.0.1 for localhost, a deployment URL for the custom domain) is sent there first:
 * the pending cookie must live on the host the callback comes back to.
 */
import { NextResponse, type NextRequest } from "next/server";
import { appConfig } from "@/lib/app.config";
import { accountsPages } from "@/lib/server/accounts-pages";
import { callbackUrl, EnvError, serverEnv } from "@/lib/server/env";
import { randomToken, readPending, s256, safeReturnPath, writePending } from "@/lib/server/session";
import { misconfigured, redirectTo } from "@/lib/server/responses";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  // A router prefetch must not start a sign-in (it would set a pending cookie nobody uses).
  if (request.headers.get("next-router-prefetch") || request.headers.get("purpose") === "prefetch" || request.headers.get("rsc")) {
    return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  let env;
  try {
    env = serverEnv();
  } catch (error) {
    if (error instanceof EnvError) return misconfigured(error);
    throw error;
  }
  const params = request.nextUrl.searchParams;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const own = new URL(env.publicUrl);
  if (host && host !== own.host && params.get("bounced") !== "1") {
    const there = new URL(`/auth/sign-in${request.nextUrl.search}`, env.publicUrl);
    there.searchParams.set("bounced", "1");
    return NextResponse.redirect(there, { status: 307, headers: { "Cache-Control": "no-store" } });
  }

  if (env.deviceSignIn) {
    const target = new URL("/sign-in/device", env.publicUrl);
    target.searchParams.set("return_to", safeReturnPath(params.get("return_to") ?? appConfig.home));
    return NextResponse.redirect(target, { status: 303, headers: { "Cache-Control": "no-store" } });
  }

  const back = safeReturnPath(params.get("return_to") ?? appConfig.home);
  let signInPage: string;
  try {
    signInPage = (await accountsPages()).authorize;
  } catch (error) {
    console.error(`The sign-in page of Silicon Accounts at ${env.accountsBackendUrl} is not known: ${error instanceof Error ? error.message : String(error)}`);
    const target = new URL("/sign-in?error=accounts_unreachable", env.publicUrl);
    if (back !== "/") target.searchParams.set("return_to", back);
    return redirectTo(target);
  }

  const state = randomToken(16);
  const verifier = randomToken(32);
  const query = new URLSearchParams({
    app_id: env.appId,
    redirect_uri: callbackUrl(env),
    response_type: "code",
    state,
    code_challenge: s256(verifier),
    code_challenge_method: "S256",
  });
  const scopes = appConfig.signIn.scopes.filter(scope => /^[a-z_]+$/.test(scope));
  if (scopes.length) query.set("scope", scopes.join(" "));
  const prompt = params.get("prompt");
  if (prompt === "login" || prompt === "select_account") query.set("prompt", prompt);
  if (params.get("intent") === "signup") query.set("intent", "signup");

  const response = NextResponse.redirect(`${signInPage}?${query.toString()}`, 303);
  writePending(response, [...readPending(request), { s: state, v: verifier, r: back, t: Date.now() }]);
  response.headers.set("Cache-Control", "no-store");
  return response;
}
