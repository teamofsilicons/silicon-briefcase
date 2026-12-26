/**
 * What the API proxy (app/api/[...path]/route.ts) passes between the browser and the app's service, as plain functions
 * so the unit tests can pin it down. The rule: forward what describes the request, never what authenticates the browser
 * to this site (cookies stay here, and the browser's own Authorization is replaced by the session's bearer token).
 */
import { appConfig } from "../app.config";

/** Request headers passed to the app's service (plus appConfig.api.forwardHeaders). */
export const FORWARD_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "content-type",
  "content-length",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
  "range",
  "if-range",
  "idempotency-key",
  "x-request-id",
  // Set by CloudFront: the service picks the upload route from it (Vercel's own: forwardRequestHeaders).
  "cloudfront-viewer-country",
] as const;

/**
 * Response headers passed back to the browser (plus appConfig.api.exposeHeaders). Content-Encoding is not: fetch has
 * already decoded the body. Content-Length is, when the body was not encoded (relayResponseHeaders): downloads show
 * their progress, a cut-off one is noticed, and a CDN answers byte ranges only when it knows the length.
 */
export const RELAY_RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "content-security-policy",
  "content-language",
  "content-range",
  "accept-ranges",
  "etag",
  "last-modified",
  "location",
  "retry-after",
  "link",
  "x-request-id",
] as const;

const lower = (names: readonly string[] | undefined) => (names ?? []).map(name => name.toLowerCase());

/** The headers for the call to the app's service: the allowlist, the client's address and agent, and the bearer token. */
export function forwardRequestHeaders(incoming: Headers, token: string, client: Record<string, string>, extra: readonly string[] = appConfig.api?.forwardHeaders ?? []): Headers {
  const out = new Headers();
  for (const name of [...FORWARD_REQUEST_HEADERS, ...lower(extra)]) {
    if (name === "authorization" || name === "cookie" || name === "host") continue;
    const value = incoming.get(name);
    if (value !== null) out.set(name, value);
  }
  const country = incoming.get("x-vercel-ip-country");
  if (country) out.set("cloudfront-viewer-country", country);
  for (const [name, value] of Object.entries(client)) out.set(name, value);
  const optOut = appConfig.api?.telemetryOptOut;
  if (optOut) out.set(optOut.toLowerCase(), "off");
  out.set("authorization", `Bearer ${token}`);
  return out;
}

/** The headers of the answer the browser gets: the allowlist, never cached by anything shared, never sniffed. */
export function relayResponseHeaders(upstream: Headers, extra: readonly string[] = appConfig.api?.exposeHeaders ?? []): Headers {
  const out = new Headers();
  for (const name of [...RELAY_RESPONSE_HEADERS, ...lower(extra)]) {
    if (name === "set-cookie" || name === "content-length" || name === "content-encoding" || name === "transfer-encoding") continue;
    const value = upstream.get(name);
    if (value !== null) out.set(name, value);
  }
  const length = upstream.get("content-length");
  if (length !== null && !upstream.has("content-encoding")) out.set("content-length", length);
  // Answers carry one account's data: no shared cache (a CDN in front of this site) may keep them. The service says
  // itself what the browser may keep (files, previews and links to storage).
  const own = upstream.get("cache-control");
  const cache = own?.startsWith("private") ? own : "private, no-store";
  // Part of a file is never compressed on the way out: its byte positions would no longer match Content-Range.
  out.set("cache-control", upstream.has("content-range") ? `${cache}, no-transform` : cache);
  out.set("x-content-type-options", "nosniff");
  return out;
}

/**
 * The service path for what follows `/api/` in the browser's address (still percent-encoded, passed on exactly), or
 * null when a segment is empty, a dot segment, or an encoded slash, backslash or dot that could climb out of the
 * service's path once decoded.
 */
export function upstreamPath(rest: string): string | null {
  if (!rest) return null;
  for (const segment of rest.split("/")) {
    if (segment === "") return null;
    // ".", "..", "%2e", "%2E%2e", ".%2e": what a server reads as "this" or "the parent" folder once decoded.
    if (/^(?:\.|%2e)+$/i.test(segment) && segment.replace(/%2e/gi, ".").length <= 2) return null;
    if (/%2f|%5c|\\/i.test(segment)) return null;
  }
  return rest;
}
