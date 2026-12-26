/** The boot check: every setting read at once, one exact sentence per problem, never a secret's value. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedOrigins, callbackUrl, EnvError, readEnv, secureCookies } from "../lib/server/env";
import { TEST_ENV } from "./env";

const read = (overrides: Record<string, string | undefined>) => {
  const source: Record<string, string | undefined> = { ...TEST_ENV, ...overrides };
  for (const [key, value] of Object.entries(overrides)) if (value === undefined) delete source[key];
  return readEnv(source);
};

const problemsOf = (overrides: Record<string, string | undefined>): string[] => {
  try {
    read(overrides);
  } catch (error) {
    assert.ok(error instanceof EnvError, `expected an EnvError, got ${error}`);
    return error.problems;
  }
  assert.fail("expected the environment to be refused");
};

test("a complete environment is read and normalised", () => {
  const env = read({ SILICON_ACCOUNTS_BACKEND_URL: "http://127.0.0.1:9589/", SILICON_BRIEFCASE_BACKEND_URL: "http://127.0.0.1:4261/" });
  assert.equal(env.appId, "briefcase");
  assert.equal(env.accountsBackendUrl, "http://127.0.0.1:9589");
  assert.equal(env.backendUrl, "http://127.0.0.1:4261");
  assert.equal(env.appApiUrl, "http://127.0.0.1:4261/api");
  assert.equal(env.publicUrl, "http://127.0.0.1:4260");
  assert.equal(callbackUrl(env), "http://127.0.0.1:4260/auth/callback");
  assert.equal(secureCookies(env), false);
});

test("APP_ID defaults to lib/app.config.ts and every address to lib/endpoints.ts; old names are not read", () => {
  const env = read({
    APP_ID: undefined, SILICON_ACCOUNTS_BACKEND_URL: undefined, SILICON_BRIEFCASE_BACKEND_URL: undefined, SILICON_BRIEFCASE_URL: undefined,
    ACCOUNTS_URL: "https://old.example", ACCOUNTS_API_URL: "https://old.example", APP_API_URL: "https://old.example/api", PUBLIC_URL: "https://old.example",
  });
  assert.equal(env.appId, "briefcase");
  assert.equal(env.accountsBackendUrl, "https://backend.accounts.teamofsilicons.com");
  assert.equal(env.appApiUrl, "https://backend.briefcase.teamofsilicons.com/api");
  assert.equal(callbackUrl(env), "https://briefcase.teamofsilicons.com/auth/callback");
});

test("every missing setting is named at once, with what to set", () => {
  const problems = problemsOf({ APP_SECRET: undefined, SESSION_SECRET: undefined });
  assert.equal(problems.length, 2);
  assert.match(problems[0]!, /^APP_SECRET is not set\. It is the app secret of "briefcase" \(sa_app_…\)/);
  assert.match(problems[1]!, /^SESSION_SECRET is not set\. .*openssl rand -base64 48$/);
  const error = (() => { try { read({ SESSION_SECRET: undefined }); } catch (failure) { return failure as EnvError; } })()!;
  assert.match(error.message, /^Briefcase cannot start: one setting is missing or wrong\.\n {2}- SESSION_SECRET is not set\./);
});

test("malformed values are refused with the reason, and secrets are never echoed", () => {
  const secret = "not-a-secret-value-123";
  const problems = problemsOf({ APP_SECRET: secret, SESSION_SECRET: "too short", APP_ID: "Briefcase!" });
  assert.ok(problems.some(problem => problem.startsWith('APP_ID is "Briefcase!"; an app_id is 2 to 40 characters')));
  assert.ok(problems.includes('APP_SECRET does not look like a Silicon Accounts app secret: those start with "sa_app_". Copy the secret of "Briefcase!" exactly.'));
  assert.ok(problems.includes("SESSION_SECRET is 9 bytes; it must be at least 32. Generate one with: openssl rand -base64 48"));
  assert.ok(!problems.join(" ").includes(secret), "the secret's value never appears");
  assert.ok(!problems.join(" ").includes("too short"), "the session secret's value never appears");
});

test("URLs must be http(s) origins where an origin is meant", () => {
  assert.deepEqual(problemsOf({ SILICON_ACCOUNTS_BACKEND_URL: "backend.accounts.example" }), ['SILICON_ACCOUNTS_BACKEND_URL is "backend.accounts.example", which is not a URL. Set it to something like https://backend.accounts.teamofsilicons.com.']);
  assert.deepEqual(problemsOf({ SILICON_BRIEFCASE_URL: "https://example.test/app" }), ['SILICON_BRIEFCASE_URL is "https://example.test/app"; it must be an origin alone (scheme://host[:port]) without the path "/app", like https://briefcase.teamofsilicons.com.']);
  assert.deepEqual(problemsOf({ SILICON_ACCOUNTS_BACKEND_URL: "ftp://accounts.example" }), ['SILICON_ACCOUNTS_BACKEND_URL is "ftp://accounts.example"; it must start with https:// (or http:// for a local stack), like https://backend.accounts.teamofsilicons.com.']);
  assert.deepEqual(problemsOf({ SILICON_BRIEFCASE_BACKEND_URL: "https://user:pw@backend.example" }), ['SILICON_BRIEFCASE_BACKEND_URL is "https://user:pw@backend.example"; it must not carry credentials, a query or a #fragment. Set it to something like https://backend.briefcase.teamofsilicons.com.']);
  assert.deepEqual(problemsOf({ EXTRA_IMG_ORIGINS: "http://127.0.0.1:9594, nope" }), ['EXTRA_IMG_ORIGINS has "nope", which is not an origin; each entry must look like https://example.com.']);
});

test("TRANSFER_ORIGINS names exact origins: none by default, never a wildcard", () => {
  assert.deepEqual(read({}).transferOrigins, []);
  assert.deepEqual(read({ TRANSFER_ORIGINS: "https://d1.cloudfront.net/, https://bucket.s3.us-east-1.amazonaws.com" }).transferOrigins, ["https://d1.cloudfront.net", "https://bucket.s3.us-east-1.amazonaws.com"]);
  assert.deepEqual(problemsOf({ TRANSFER_ORIGINS: "https://*.amazonaws.com" }), ["TRANSFER_ORIGINS has a wildcard; name each origin exactly, so files can only travel to and from this app's own storage."]);
  assert.deepEqual(problemsOf({ TRANSFER_ORIGINS: "https://bucket.test/files" }), ['TRANSFER_ORIGINS has "https://bucket.test/files"; each entry must be an origin (scheme://host[:port]), separated by commas.']);
});

test("production needs https outside loopback", () => {
  assert.deepEqual(problemsOf({ NODE_ENV: "production", SILICON_BRIEFCASE_URL: "http://remind.example" }), ['SILICON_BRIEFCASE_URL is "http://remind.example"; in production it must use https:// (plain http is only for localhost and 127.0.0.1).']);
  const env = read({ NODE_ENV: "production", SILICON_BRIEFCASE_URL: "https://remind.teamofsilicons.com", SILICON_ACCOUNTS_BACKEND_URL: undefined });
  assert.equal(secureCookies(env), true);
  assert.equal(env.production, true);
  // A local production run (next start on a loopback address) is fine.
  assert.equal(read({ NODE_ENV: "production" }).publicUrl, "http://127.0.0.1:4260");
});

test("the same-origin guard accepts this site, EXTRA_ORIGINS and, in development, its loopback twin", () => {
  const dev = allowedOrigins(read({ EXTRA_ORIGINS: "https://briefcase.example" }));
  assert.ok(dev.has("http://127.0.0.1:4260"));
  assert.ok(dev.has("http://localhost:4260"));
  assert.ok(dev.has("https://briefcase.example"));
  assert.ok(!dev.has("http://localhost:4261"));
  const production = allowedOrigins(read({ NODE_ENV: "production", SILICON_BRIEFCASE_URL: "https://briefcase.example" }));
  assert.deepEqual([...production], ["https://briefcase.example"]);
});
