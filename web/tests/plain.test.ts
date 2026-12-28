import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, networkError } from "../lib/errors";
import { plainWords } from "../lib/plain";

const failure = (status: number, code: string, message: string, more = {}) => new ApiError({ status, code, message, ...more });

test("a failure is said in plain words, never as the service's own message for developers", () => {
  assert.equal(plainWords(failure(403, "forbidden", "The actor is not authorized for this action.")), "You don’t have permission to do this.");
  assert.equal(plainWords(failure(409, "entry_name_exists", "The request conflicts with the current resource state.")), "Something here already has that name. Choose another name.");
  assert.equal(plainWords(failure(409, "metadata_conflict", "The request conflicts with the current resource state.")), "Something changed in the meantime. Refresh the page and try again.");
  assert.equal(plainWords(failure(502, "service_unreachable", "This site could not reach its service for GET /v1/x: ECONNREFUSED.")), "Briefcase isn’t working right now. Please try again in a minute.");
  assert.equal(plainWords(failure(401, "token_revoked", "This access token was issued before…")), "You’re signed out. Please sign in again.");
  assert.equal(plainWords(networkError(new TypeError("fetch failed"), "GET", "/v1/x")), "We can’t reach Briefcase. Check your internet and try again.");
  assert.equal(plainWords(failure(429, "daily_upload_limit_exhausted", "…", { retryAfter: 7200 })), "You’ve reached today’s upload limit. Try again in 2 hours.");
});

test("a specific message with no plain words here is still shown", () => {
  assert.equal(plainWords(failure(422, "handle_taken", "That username is taken.", { hint: "Try another." })), "That username is taken. Try another.");
});

test("the app's own errors say their words, and the browser's never show", () => {
  assert.equal(plainWords(new Error("Choose who to share with.")), "Choose who to share with.");
  assert.equal(plainWords(ApiError.from(new Error("Choose who to share with."))), "Choose who to share with.");
  assert.equal(plainWords(new TypeError("x is not a function")), "Something went wrong. Please try again.");
});
