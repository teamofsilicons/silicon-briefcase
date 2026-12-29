/**
 * GET /api/apps/{app_id}: an app's public name and logo, from Silicon Accounts, for the folders and files apps keep in a
 * Briefcase. The browser talks to this site only, so the server asks and keeps the answer for a few minutes. An app
 * Accounts does not know keeps its ID as its name.
 */
import type { NextRequest, NextResponse } from "next/server";
import { APP_ID_PATTERN, EnvError, serverEnv, type ServerEnv } from "@/lib/server/env";
import { json, misconfigured } from "@/lib/server/responses";
import { errorBody, readSession } from "@/lib/server/session";
import type { AppInfo } from "@/lib/briefcase/types";

export const dynamic = "force-dynamic";

const KEEP = 10 * 60_000;
const known = new Map<string, { at: number; info: AppInfo }>();
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;

export async function GET(request: NextRequest, { params }: { params: Promise<{ app: string }> }): Promise<NextResponse> {
  let env: ServerEnv;
  try {
    env = serverEnv();
  } catch (error) {
    if (error instanceof EnvError) return misconfigured(error);
    throw error;
  }
  const { app } = await params;
  if (!readSession(request)) return json(401, errorBody("signed_out", "Sign in to see this app.", "Sign in again."));
  if (!APP_ID_PATTERN.test(app)) return json(400, errorBody("invalid_app_id", "That is not an app ID.", "Use an app ID such as dm."));
  const kept = known.get(app);
  if (kept && kept.at > Date.now() - KEEP) return json(200, kept.info);
  let info: AppInfo = { id: app, name: app, logo_url: null };
  try {
    const response = await fetch(`${env.accountsBackendUrl}/v1/apps/${app}/public`, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(4_000) });
    if (!response.ok && response.status !== 404) return json(502, errorBody("app_unavailable", "Silicon Accounts did not describe this app.", "Try again in a moment."));
    if (response.ok) {
      const body = (await response.json()) as { name?: unknown; logo_url?: unknown };
      const logo = text(body.logo_url);
      info = { id: app, name: text(body.name) ?? app, logo_url: logo && /^(https:\/\/|data:image\/)/.test(logo) ? logo : null };
    }
  } catch {
    return json(502, errorBody("app_unavailable", "Silicon Accounts could not be reached.", "Try again in a moment."));
  }
  if (known.size >= 500) known.clear();
  known.set(app, { at: Date.now(), info });
  return json(200, info);
}
