// What all backend tests of the pods share: people, requests, the database, the storage and the containers.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { deflateSync, crc32 } from 'node:zlib';

export { sleep, randomUUID, randomBytes };
export const FORMER = 'briefcase-former', PRESENT = 'briefcase-present', PLAIN = 'briefcase-plain', CUSTOMER = 'customer-files';   // PLAIN keeps no versions
/** The folder for new files, and the one inside it where large uploads wait until they are complete. */
export const FOLDER = process.env.BRIEFCASE_S3_KEY_PREFIX, WAITING = `${FOLDER}/staging/`;
if (!FOLDER) throw new Error('BRIEFCASE_S3_KEY_PREFIX is not set');
export const NEIGHBOURS = 'http://127.0.0.1:9589';
export const GUARD = 'http://127.0.0.1:9000';
const STORAGE = 'http://127.0.0.1:9090';
export const PORTS = { host: 8080, api1: 8081, api2: 8082, worker1: 8083, worker2: 8084, powerful: 8085 };
export const people = {
  ada: '00000000-0000-4000-8000-00000000ada0', ben: '00000000-0000-4000-8000-00000000be00',
  eve: '00000000-0000-4000-8000-00000000e0e0', scout: '00000000-0000-4000-8000-00000000500f',
};
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const post = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());

// ------------------------------------------------------------------ what passed

let passed = 0;
const failed = [];
export function check(what, good, detail) {
  if (good) { passed += 1; return true; }
  failed.push(what);
  console.log(`  FAILED: ${what}${detail === undefined ? '' : `\n    ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 1500)}`);
  return false;
}
export async function part(name, work) {
  const before = [passed, failed.length];
  const started = Date.now();
  try { await work(); } catch (error) { check(`${name}: ${error.stack ?? error}`, false); }
  console.log(`${failed.length === before[1] ? 'ok    ' : 'FAILED'} ${name} (${passed - before[0]} checks, ${((Date.now() - started) / 1000).toFixed(1)} s)`);
}
/** Ends the test. Fewer checks than `atLeast` means it tested nothing, and that is a failure too. */
export function end(atLeast) {
  if (passed < atLeast) failed.push(`only ${passed} of at least ${atLeast} checks ran`);
  console.log(failed.length ? `\n${failed.length} FAILED, ${passed} passed:\n- ${failed.map((f) => f.split('\n')[0]).join('\n- ')}` : `${passed} checks passed`);
  process.exit(failed.length ? 1 : 0);
}
export async function until(what, seconds, ask) {
  const stop = Date.now() + seconds * 1000;
  for (;;) {
    let value;
    try { value = await ask(); } catch { value = undefined; }
    if (value) return value;
    if (Date.now() > stop) throw new Error(`waited ${seconds} s in vain: ${what}`);
    await sleep(250);
  }
}

// ------------------------------------------------------------------ requests

const tokens = new Map();
export async function token(who) {
  if (!tokens.has(who)) tokens.set(who, post(`${NEIGHBOURS}/test/token`, { who }).then((r) => r.token));
  return tokens.get(who);
}
/** The next request of this person comes with a new sign-in. */
export const signInAgain = (who) => tokens.delete(who);
/** What another app sends for a person. */
export const proof = (who, scopes, app = 'waveform', receiver) => post(`${NEIGHBOURS}/test/proof`, { who, app, scopes, receiver }).then((r) => r.proof);

/** One request to a copy. `as`: a person, `proof`: a proof, `json`: a body, `key`: an idempotency key. */
export async function call(method, path, { as, proof: shown, json, body, headers = {}, key, at = 'api1', signal, duplex } = {}) {
  const all = { ...headers };
  if (as) all.authorization = `Bearer ${await token(as)}`;
  if (shown) all.authorization = `Proof ${shown}`;
  if (json !== undefined) all['content-type'] ??= 'application/json';
  if (key !== null && !['GET', 'HEAD'].includes(method)) all['idempotency-key'] = key ?? randomUUID();
  const url = path.startsWith('http') ? path : `http://127.0.0.1:${PORTS[at]}${path.startsWith('/webhook') || path === '/health' || path.endsWith('z') ? '' : '/api/v1'}${path}`;
  const answer = await fetch(url, { method, headers: all, body: json === undefined ? body : JSON.stringify(json), redirect: 'manual', signal, duplex });
  const bytes = Buffer.from(await answer.arrayBuffer());
  let value;
  if ((answer.headers.get('content-type') ?? '').includes('json')) { try { value = JSON.parse(bytes.toString()); } catch { /* not JSON after all */ } }
  return { status: answer.status, headers: answer.headers, bytes, json: value, code: value?.error?.code };
}
export const describe = (answer) => `${answer.status} ${answer.bytes.toString().slice(0, 400)}`;

export function form(fields, name, bytes, type) {
  const data = new FormData();
  for (const [field, value] of Object.entries(fields)) data.append(field, String(value));
  data.append('file', new Blob([bytes], type ? { type } : {}), name);
  return data;
}
export const upload = (who, name, bytes, { fields = {}, type, ...more } = {}) => call('POST', '/uploads', { as: who, body: form(fields, name, bytes, type), ...more });

export async function folder(who, name, more = {}) {
  const { at, ...fields } = more;
  const made = await call('POST', '/entries', { as: who, at, json: { name, ...fields } });
  if (made.status !== 201) throw new Error(`no folder ${name}: ${describe(made)}`);
  return made.json;
}
export async function file(who, name, bytes, more) {
  const made = await upload(who, name, bytes, more);
  if (made.status !== 201) throw new Error(`no file ${name}: ${describe(made)}`);
  return made.json;
}
/** The body of an upload as a browser writes it. */
export function browserBody(parent, name, bytes) {
  const line = 'pods-test-line';
  const head = Buffer.from(`--${line}\r\ncontent-disposition: form-data; name="parent_id"\r\n\r\n${parent}\r\n--${line}\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: application/octet-stream\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${line}--\r\n`);
  return { type: `multipart/form-data; boundary=${line}`, head, tail, size: head.length + bytes + tail.length };
}
/** Opens an upload of Ada by hand, so that the test decides what is sent and when it stops. `length` false: not announced. */
export async function beginUpload(parent, name, bytes, { key, length = true, announce = 0, at = 'api1' } = {}) {
  const wrap = browserBody(parent, name, bytes), socket = connect(PORTS[at], '127.0.0.1');
  let answer = '', closed = false;
  socket.on('data', (data) => { answer += data; }); socket.on('close', () => { closed = true; }); socket.on('error', () => {});
  await new Promise((done, fail) => { socket.once('connect', done); socket.once('error', fail); });
  socket.write(`POST /api/v1/uploads HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${await token('ada')}\r\nidempotency-key: ${key}\r\ncontent-type: ${wrap.type}\r\n${length ? `content-length: ${wrap.size + announce}` : 'transfer-encoding: chunked'}\r\n\r\n`);
  const send = (data) => new Promise((done) => { if (closed || socket.destroyed) return done(); socket.write(length ? data : Buffer.concat([Buffer.from(`${data.length.toString(16)}\r\n`), data, Buffer.from('\r\n')]), () => done()); setTimeout(done, 20_000).unref(); });
  await send(wrap.head);
  return { socket, send, wrap, answer: () => answer, closed: () => closed };
}
/** Sends a file straight to the storage, part by part. `only` sends just some parts and returns the last answer.
 * `at` may be a function that names a copy for every round. */
export async function direct(who, name, bytes, { key = randomUUID(), only, at, fields = {} } = {}) {
  const size = 8 << 20;
  const parts = Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.subarray(i * size, (i + 1) * size));
  const json = { name, size: bytes.length, sha256: sha(bytes), part_sha256: parts.map(sha), content_type: 'application/octet-stream', ...fields };
  for (let round = 0; ; round += 1) {
    const answer = await call('POST', '/uploads/direct', { as: who, json, key, at: typeof at === 'function' ? at(round) : at });
    if (answer.status !== 202 || round > 4) return answer;
    for (const link of answer.json.parts) {
      if (only && !only.includes(link.part_number)) continue;
      const sent = await fetch(link.url, { method: 'PUT', headers: link.headers, body: parts[link.part_number - 1] });
      if (!sent.ok) throw new Error(`a part was refused: ${sent.status} ${await sent.text()}`);
      await sent.arrayBuffer();
    }
    if (only) return answer;
  }
}
export function webhook(type, data, { at = 'api1', secret = process.env.BRIEFCASE_ACCOUNTS_WEBHOOK_SECRET, id = randomUUID(), occurred = new Date() } = {}) {
  const body = JSON.stringify({ event_id: id, type, occurred_at: occurred.toISOString(), app_id: 'briefcase', silicon: null, data });
  const time = String(Math.floor(Date.now() / 1000));
  const signature = `v1=${createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')}`;
  return call('POST', '/webhook/', { at, body, key: null, headers: {
    'content-type': 'application/json', 'x-accounts-timestamp': time, 'x-accounts-signature': signature, 'x-accounts-event-id': id, 'x-accounts-event-type': type } });
}

// ------------------------------------------------------------------ the database, as any of its users

/** Runs statements in one transaction. Gives the rows of the last one that has any, and in `did` what the last one did. */
export function sql(text, { user = 'postgres', database = 'briefcase' } = {}) {
  return new Promise((resolve, reject) => {
    const socket = connect(5432, '127.0.0.1');
    let held = Buffer.alloc(0), asked = false, columns = [], problem;
    let rows = [];
    const send = (kind, content) => {
      const size = Buffer.alloc(4); size.writeInt32BE(content.length + 4);
      socket.write(Buffer.concat([Buffer.from(kind), size, content]));
    };
    socket.on('connect', () => send('', Buffer.concat([Buffer.from([0, 3, 0, 0]), Buffer.from(`user\0${user}\0database\0${database}\0\0`)])));
    socket.on('error', reject);
    socket.on('data', (data) => {
      held = Buffer.concat([held, data]);
      while (held.length >= 5 && held.length > held.readInt32BE(1)) {
        const kind = String.fromCharCode(held[0]), end = 1 + held.readInt32BE(1), m = held.subarray(5, end);
        held = held.subarray(end);
        if (kind === 'E') {
          problem = new Error(m.toString().split('\0').filter((f) => 'CM'.includes(f[0])).map((f) => f.slice(1)).join(' '));
          if (!asked) { socket.destroy(); reject(problem); return; }
        } else if (kind === 'R' && m.readInt32BE(0) !== 0) { socket.destroy(); reject(new Error('the database wants a password')); return; }
        else if (kind === 'C') rows.did = m.toString('utf8', 0, m.length - 1);
        else if (kind === 'T') {
          columns = []; rows = [];
          for (let i = 0, at = 2; i < m.readInt16BE(0); i += 1) { const stop = m.indexOf(0, at); columns.push(m.toString('utf8', at, stop)); at = stop + 19; }
        } else if (kind === 'D') {
          const row = {};
          for (let i = 0, at = 2; i < m.readInt16BE(0); i += 1) {
            const size = m.readInt32BE(at); at += 4;
            row[columns[i]] = size < 0 ? null : m.toString('utf8', at, at += size);
          }
          rows.push(row);
        } else if (kind === 'Z') {
          if (!asked) { asked = true; send('Q', Buffer.from(`${text}\0`)); } else { socket.end(); if (problem) reject(problem); else resolve(rows); }
        }
      }
    });
  });
}
export const one = async (text, more) => Object.values((await sql(text, more))[0] ?? {})[0];

// ------------------------------------------------------------------ the storage, without the guard

export const s3 = (method, bucket, name = '', query = '', headers = {}, body) =>
  fetch(`${STORAGE}/${bucket}/${name.split('/').map(encodeURIComponent).join('/')}${query && `?${query}`}`, { method, body,
    headers: { ...(typeof body === 'string' && { 'content-type': body.startsWith('<') ? 'application/xml' : 'text/plain' }), ...headers } });
/** All versions and delete markers of the names that begin like this, as [name, version, marker]. */
export async function versions(bucket, beginning = '') {
  const text = await (await s3('GET', bucket, '', `versions&prefix=${encodeURIComponent(beginning)}`)).text();
  if (text.includes('<IsTruncated>true')) throw new Error('more versions than one page');
  return [...text.matchAll(/<(Version|DeleteMarker)>(.*?)<\/\1>/gs)].map(([, kind, inner]) => {
    const field = (name) => new RegExp(`<${name}>(.*?)</${name}>`, 's').exec(inner)?.[1];
    return [field('Key'), field('VersionId'), kind === 'DeleteMarker', field('ETag'), field('LastModified')];
  });
}
export const calls = () => fetch(`${GUARD}/__calls`).then((r) => r.json());
export const failNext = (wish) => post(`${GUARD}/__fail`, wish);
/** Every email and every paid search call that reached the stand-ins; and how long each email takes there from now on. */
export const outside = () => fetch(`${NEIGHBOURS}/test/outside`).then((r) => r.json());
export const emailsTake = (milliseconds) => post(`${NEIGHBOURS}/test/outside`, { milliseconds });
/** Where a file's bytes are: [{name, version, bucket, versionId}], newest first. */
export async function objects(entry) {
  return (await sql(`SELECT object_key, bucket_name, storage_prefix, version_id, object_version_id FROM briefcase.entry_versions
    WHERE entry_id = '${entry}' ORDER BY version_number DESC`)).map((row) => ({ ...row, name: `${row.storage_prefix ? `${row.storage_prefix}/` : ''}${row.object_key}` }));
}

// ------------------------------------------------------------------ the containers (test/run.sh does it)

let asked = 0;
export async function host(...words) {
  asked += 1;
  const file = `/tmp/answer-${asked}`;
  console.log(`@ ${asked} ${words.join(' ')}`);
  await until(`the host did not do: ${words.join(' ')}`, 120, () => existsSync(file));
  const text = readFileSync(file, 'utf8').trim();
  unlinkSync(file);
  return text;
}
/** What /briefcase-check-files says, as the user of the worker or the API: { code, 'files in the database': 9, 'files in the database, missing': 0, ... } */
export async function checkFiles(user = 'worker') {
  const lines = (await host('check', user)).split('\n'), said = { code: Number(lines.pop()), text: lines.join('\n') };
  let section = '';
  for (const line of lines) {
    const [, inner, name, number] = /^( *)(.+): (\d+)$/.exec(line) ?? [];
    if (!name) continue;
    if (!inner) section = name;
    said[inner ? `${section}, ${name}` : name] = Number(number);
  }
  return said;
}
export const ready = (name, seconds = 40) => until(`${name} is not ready`, seconds, async () => (await fetch(`http://127.0.0.1:${PORTS[name]}/readyz`)).ok);
export async function start(name, ...settings) {
  await host('start', name, ...settings);
  await ready(name).catch(async () => { throw new Error(`${name} did not start. It said: ${(await host('logs', name, '6')).slice(-900)}`); });
}

// ------------------------------------------------------------------ made-up files

export function picture(width = 640, height = 480) {
  const part = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let i = 0; i < rows.length; i += 1) if (i % (width * 3 + 1)) rows[i] = (i * 7) % 251;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', head), part('IDAT', deflateSync(rows)), part('IEND', Buffer.alloc(0))]);
}
