"use client";

/**
 * Sending a file to a drive. Small ones go through this site in one request. Large ones go straight to storage in parts
 * where the server allows it (TRANSFER_ORIGINS): POST /v1/uploads/direct lists the parts storage does not hold yet, and
 * the same call is repeated until it answers with the stored file. A failed part, an expired link and a retry are all
 * handled by asking again. What is left (storage cannot take it, and it is more than this site's host relays) goes to
 * the service itself, with a ticket this site's server gets for it: the sign-in stays on the server.
 */
import { createContext, useContext } from "react";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { ApiError, errorFromResponse, networkError } from "../errors";
import { api, sendWithProgress } from "./api";

const MIB = 1024 * 1024;
export const LARGE_FILE = 8 * MIB;
/** What goes through this site: its host takes at most 4.5 MB in one request, the form around the file included. */
export const RELAYED_FILE = 4 * MIB;
const CONCURRENT_PARTS = 6;
/** Rounds in a row that bring nothing new before an upload gives up. */
const IDLE_ROUNDS = 4;

/** Whether large files may skip this site, given by the server's layouts (providers.tsx). */
const DirectTransfersContext = createContext(false);
export const DirectTransfersProvider = DirectTransfersContext.Provider;
export const useDirectTransfers = () => useContext(DirectTransfersContext);

interface Destination {
  parent_id?: string;
  drive?: string;
  self_destruct_minutes?: number;
}

interface UploadOptions {
  signal: AbortSignal;
  /** Keep it for the retries of one file: storage is then sent only what it does not hold. */
  idempotencyKey: string;
  /** Called with the share of the file sent so far, 0 to 1. */
  onUploadProgress: (sent: number) => void;
}

interface Part {
  part_number: number;
  url: string;
  headers: Record<string, string>;
}

/** Files that cannot go straight to storage (their drive has its owner's own bucket, or this network blocks storage), so a retry does not ask again. */
const ordinaryOnly = new WeakSet<File>();

export async function uploadFile(file: File, destination: Destination, { direct, ...options }: UploadOptions & { direct: boolean }): Promise<void> {
  if (direct && file.size > LARGE_FILE && !ordinaryOnly.has(file)) {
    try {
      // Its own key: the service refuses one key for both routes.
      return await uploadDirectly(file, destination, { ...options, idempotencyKey: `direct-${options.idempotencyKey}` });
    } catch (error) {
      if (!ApiError.is(error, "direct_upload_unavailable") && !ApiError.is(error, "storage_unreachable")) throw error;
      ordinaryOnly.add(file);
    }
  }
  const body = new FormData();
  body.set("file", file, file.name);
  for (const [name, value] of Object.entries(destination)) body.set(name, String(value));
  if (file.size <= RELAYED_FILE) await api.post("/v1/uploads", undefined, { raw: body, ...options });
  else await uploadWithTicket(body, options);
}

/** One request to the service itself. A retry gets its own ticket and keeps the file's key. */
async function uploadWithTicket(body: FormData, { signal, idempotencyKey, onUploadProgress }: UploadOptions): Promise<void> {
  const { ticket, url } = await api.post<{ ticket: string; url: string }>("/v1/uploads/tickets", undefined, { signal });
  const headers = { Accept: "application/json", "Idempotency-Key": idempotencyKey, "X-Briefcase-Upload-Ticket": ticket };
  let response: Response;
  try {
    response = await sendWithProgress(url, "POST", headers, body, signal, onUploadProgress);
  } catch (error) {
    throw networkError(error, "POST", "/v1/uploads", "Briefcase");
  }
  if (!response.ok) throw errorFromResponse(response, await response.json().catch(() => null), "POST", "/v1/uploads");
}

async function uploadDirectly(file: File, destination: Destination, { signal, idempotencyKey, onUploadProgress }: UploadOptions): Promise<void> {
  // The service's own rule: a thousandth of the file in whole MiB, at least 8.
  const partSize = Math.max(8, Math.ceil(file.size / (1000 * MIB))) * MIB;
  const body = { ...destination, name: file.name, content_type: file.type || undefined, size: file.size, ...(await checksums(file, partSize, signal)) };
  let missing = Infinity;
  let idle = 0;
  let lost = false;
  for (;;) {
    let parts: Part[] | undefined;
    try {
      ({ parts } = await api.post<{ parts?: Part[] }>("/v1/uploads/direct", body, { signal, idempotencyKey }));
      if (!parts) return;
      lost = false;
    } catch (error) {
      // The call whose answer was lost may still be storing the file, and then holds the key.
      const mayPass = ApiError.is(error) && ([0, 502, 503, 504].includes(error.status) || (lost && error.code === "metadata_conflict")) && !signal.aborted;
      lost = true;
      if (!mayPass || idle + 1 === IDLE_ROUNDS) throw error;
    }
    if (parts && parts.length < missing) {
      missing = parts.length;
      idle = 0;
    } else {
      idle += 1;
      if (idle === IDLE_ROUNDS) throw new ApiError({ status: 0, code: parts?.length === body.part_sha256.length ? "storage_unreachable" : "network_error", message: "Some of this file could not be sent.", hint: "Check your connection, then try again. Only what is missing is sent." });
      await pause(1000 * 2 ** idle, signal);
    }
    if (parts) await sendParts(file, partSize, parts, signal, onUploadProgress);
  }
}

/** The SHA-256 of the whole file and of each of its parts. The small reads give the page its turn in between. */
async function checksums(file: File, partSize: number, signal: AbortSignal) {
  const whole = sha256.create();
  const parts: string[] = [];
  for (let start = 0; start < file.size; start += partSize) {
    const part = new Uint8Array(Math.min(partSize, file.size - start));
    for (let at = 0; at < part.length; at += MIB) {
      if (signal.aborted) throw ApiError.from(signal.reason);
      const slice = new Uint8Array(await file.slice(start + at, start + at + MIB).arrayBuffer());
      whole.update(slice);
      part.set(slice, at);
    }
    parts.push(bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", part))));
  }
  return { sha256: bytesToHex(whole.digest()), part_sha256: parts };
}

/** Sends the parts a few at a time. One that fails is simply still missing in the service's next answer. */
async function sendParts(file: File, partSize: number, parts: Part[], signal: AbortSignal, onProgress: (sent: number) => void) {
  const blobOf = (part: Part) => file.slice((part.part_number - 1) * partSize, part.part_number * partSize);
  const held = file.size - parts.reduce((total, part) => total + blobOf(part).size, 0);
  const sent = new Map<number, number>();
  const report = () => onProgress([...sent.values()].reduce((total, bytes) => total + bytes, held) / file.size);
  const waiting = [...parts];
  const lane = async () => {
    for (let part = waiting.shift(); part; part = waiting.shift()) {
      const { part_number, url, headers } = part;
      const blob = blobOf(part);
      try {
        const response = await sendWithProgress(url, "PUT", headers, blob, signal, share => { sent.set(part_number, share * blob.size); report(); });
        if (!response.ok) throw new Error(`Storage answered ${response.status}.`);
      } catch {
        sent.delete(part_number);
        // The rest would likely fail the same way (no connection, expired links): ask again first.
        waiting.length = 0;
      }
    }
  };
  report();
  await Promise.all(Array.from({ length: CONCURRENT_PARTS }, lane));
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  setTimeout(resolve, ms);
  signal.addEventListener("abort", () => resolve(), { once: true });
});
