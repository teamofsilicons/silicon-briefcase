// Stands in for Accounts, Contacts and Organizations in the tests of the pods. Invented people only.
// Everything it signs is worthless elsewhere: the key is made when it starts.
//
//   POST /test/token {who}                        an access token for Briefcase
//   POST /test/proof {who, app, scopes, receiver}  a proof another app would send
//   POST /test/sign-out {who}                     its tokens stop being active
//   GET  /test/calls                              how often each address was asked
//   GET  /test/outside                            every email and every paid search call; POST {milliseconds}: emails take this long
//
// It also answers as Postmark and Gemini, the two services that send emails and cost money. lib.sh leads their names here.
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';

const PORT = Number(process.env.PORT ?? 9589);
const SELF = `http://127.0.0.1:${PORT}`;
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', use: 'sig', alg: 'EdDSA' };

export const people = {
  ada: { uuid: '00000000-0000-4000-8000-00000000ada0', id: 'c:ada', kind: 'carbon', name: 'Ada' },
  ben: { uuid: '00000000-0000-4000-8000-00000000be00', id: 'c:ben', kind: 'carbon', name: 'Ben', email: 'ben@people.example' },
  eve: { uuid: '00000000-0000-4000-8000-00000000e0e0', id: 'c:eve', kind: 'carbon', name: 'Eve' },
  scout: { uuid: '00000000-0000-4000-8000-00000000500f', id: 'si:scout', kind: 'silicon', name: 'Scout', custodian: 'ada' },
};
const everybody = Object.values(people);
const summary = (person) => ({
  uuid: person.uuid, kind: person.kind, id: person.id, display_name: person.name, status: 'active',
  pfp_url: `https://pfp.example/${person.uuid}.png`,
  ...(person.custodian && { custodian: { uuid: people[person.custodian].uuid, id: people[person.custodian].id } }),
});

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(person) {
  const now = Math.floor(Date.now() / 1000);
  const text = `${encode({ alg: 'EdDSA', typ: 'JWT', kid: 'test' })}.${encode({
    iss: SELF, sub: person.uuid, aud: 'briefcase', iat: now, nbf: now, exp: now + 1800, jti: randomUUID(),
    kind: person.kind, id: person.id, mid: `briefcase:${person.uuid}`, fid: `fid-${person.uuid}`, scope: 'profile email',
  })}`;
  return `${text}.${sign(null, Buffer.from(text), privateKey).toString('base64url')}`;
}
const personOf = (value) => {
  try { return everybody.find((p) => p.uuid === JSON.parse(Buffer.from(value.split('.')[1], 'base64url')).sub); } catch { return undefined; }
};

const signedOut = new Set();
const proofs = new Map();
const contacts = new Map(everybody.map((p) => [p.uuid, new Map()]));
const calls = {};
// What left our house: one line for every email and for every paid search call, with the key that tells who sent it.
const emails = [], searches = [];
let emailsTake = 0;

// One white dot, the smallest picture that is a real PNG.
function png() {
  const part = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
    const check = Buffer.alloc(4); check.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, check]);
  };
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', Buffer.from('00000001000000010800000000', 'hex')),
    part('IDAT', deflateSync(Buffer.from([0, 255]))), part('IEND', Buffer.alloc(0))]);
}

const contact = (uuid, saved) => ({
  uuid, name: saved.name, trust: saved.trust, photo_id: saved.photo_id ?? null, account: summary(everybody.find((p) => p.uuid === uuid)),
});

async function answer(request, body) {
  const url = new URL(request.url, SELF);
  const path = url.pathname;
  const key = `${request.method} ${path}`;
  calls[key] = (calls[key] ?? 0) + 1;
  const [scheme, credential] = (request.headers.authorization ?? '').split(' ');
  const json = () => JSON.parse(body.toString() || '{}');
  const form = () => new URLSearchParams(body.toString());

  if (path === '/test/token') return [200, { token: token(people[json().who]) }];
  if (path === '/test/calls') return [200, calls];
  if (path === '/test/outside') {
    if (request.method === 'POST') emailsTake = json().milliseconds;
    return [200, { emails, searches }];
  }
  if (path === '/test/sign-out') { signedOut.add(people[json().who].uuid); return [200, {}]; }
  if (path === '/test/proof') {
    const wish = json();
    const proof = `sap_test_${randomUUID()}`;
    proofs.set(proof, { person: people[wish.who], app: wish.app, scopes: wish.scopes, receiver: wish.receiver ?? 'briefcase' });
    return [200, { proof }];
  }

  // The rights at the storage, as EKS hands them to a pod that shows its token.
  if (path === '/aws/credentials') {
    if (request.headers.authorization !== 'token-of-the-pod') return [401, { message: 'Unknown pod.' }];
    return [200, { AccessKeyId: 'pods', SecretAccessKey: 'pods-secret', Token: 'session', Expiration: new Date(Date.now() + 3_600_000).toISOString().replace(/\.\d+/, '') }];
  }

  // The role a customer gives us for a bucket of their own.
  if (path === '/sts' || path === '/sts/') {
    const action = form().get('Action');
    const inner = action === 'GetCallerIdentity' ? '<Account>123456789012</Account><UserId>x</UserId><Arn>arn:aws:sts::123456789012:assumed-role/briefcase/x</Arn>'
      : `<Credentials><AccessKeyId>customer</AccessKeyId><SecretAccessKey>customer-secret</SecretAccessKey><SessionToken>x</SessionToken><Expiration>${new Date(Date.now() + 3_600_000).toISOString()}</Expiration></Credentials><AssumedRoleUser><Arn>arn:aws:sts::123456789012:assumed-role/briefcase/x</Arn><AssumedRoleId>x:x</AssumedRoleId></AssumedRoleUser>`;
    return [200, `<${action}Response xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><${action}Result>${inner}</${action}Result><ResponseMetadata><RequestId>x</RequestId></ResponseMetadata></${action}Response>`];
  }

  // Accounts
  if (path === '/.well-known/openid-configuration') {
    return [200, { issuer: SELF, authorization_endpoint: `${SELF}/authorize`, token_endpoint: `${SELF}/v1/oauth/token`, jwks_uri: `${SELF}/.well-known/jwks.json` }];
  }
  if (path === '/.well-known/jwks.json') return [200, { keys: [jwk] }];
  if (path === '/v1/oauth/introspect') {
    const token = form().get('token') ?? '';
    const person = personOf(token);
    if (!person || signedOut.has(person.uuid)) return [200, { active: false }];
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
    return [200, { active: true, sub: person.uuid, exp, token_type: 'access_token', client_id: 'briefcase' }];
  }
  if (path === '/v1/userinfo') {
    const person = personOf(credential ?? '');
    return person ? [200, { ...summary(person), membership_id: `briefcase:${person.uuid}`, version: 1, sub: person.uuid, ...(person.email && { email: person.email, email_verified: true }) }]
      : [401, { error: { code: 'invalid_token', message: 'Unknown token.' } }];
  }
  if (path.startsWith('/v1/accounts/')) {
    const wanted = decodeURIComponent(path.slice('/v1/accounts/'.length).replace('by-id/', ''));
    const person = everybody.find((p) => p.uuid === wanted || p.id === wanted);
    return person ? [200, summary(person)] : [404, { error: { code: 'not_found', message: 'No such account.' } }];
  }
  if (path.startsWith('/v1/apps/briefcase/users/')) {
    const person = everybody.find((p) => p.uuid === path.split('/').pop());
    return person ? [200, { ...summary(person), membership_id: `briefcase:${person.uuid}`, granted_scopes: ['profile'] }] : [404, { error: { code: 'not_found', message: 'No such member.' } }];
  }
  if (path === '/v1/proofs/verify') {
    const proof = proofs.get(json().proof_token);
    if (!proof || proof.receiver !== 'briefcase') return [200, { valid: false, expires_at: null }];
    return [200, {
      valid: true, proof_id: randomUUID(), kind: 'user_verification', expires_at: new Date(Date.now() + 600_000).toISOString(),
      issuing_app: { app_id: proof.app, name: proof.app }, receiving_app: { app_id: 'briefcase', name: 'Briefcase' },
      user: { uuid: proof.person.uuid, id: proof.person.id, kind: proof.person.kind, membership_id: `${proof.app}:${proof.person.uuid}` },
      scopes: proof.scopes,
    }];
  }
  if (path === '/v1/proofs/user-verification' || path === '/v1/proofs/app-verification') {
    const wish = json();
    const proof = `sap_test_${randomUUID()}`;
    proofs.set(proof, { person: personOf(wish.subject_token ?? ''), app: 'briefcase', scopes: wish.scopes, receiver: wish.receiving_app });
    return [201, { proof_id: randomUUID(), kind: path.split('/').pop().replace('-', '_'), proof_token: proof, expires_at: new Date(Date.now() + 60_000).toISOString() }];
  }

  // Organizations
  if (path.startsWith('/v1/integrations/briefcase/') && path !== '/v1/integrations/briefcase/share-check') {
    const person = personOf(credential ?? '');
    if (!person) return [401, { error: { message: 'Sign in again.' } }];
    const [what, org, action] = path.slice('/v1/integrations/briefcase/'.length).split('/');
    if (what === 'me') return [200, { account_uuid: person.uuid, organizations: [], groups: [], share_targets: [] }];
    if (org !== 'example') return [404, { error: { message: 'No such organization.' } }];
    if (person !== people.ada) return [403, { error: { message: 'Only its members see this organization.' } }];
    if (!action) return [200, { id: 'example', name: 'Example' }];
    const wish = json();
    return wish.action && (wish.action !== 'team_create' || typeof wish.name === 'string' && wish.name.length > 0)
      ? [200, { done: wish.action }]
      : [422, { error: { message: 'Say what to do.' } }];
  }

  // Contacts
  if (scheme === 'Proof') {
    const proof = proofs.get(credential);
    if (proof?.receiver !== 'silicon-contacts') return [401, { error: { message: 'Unknown proof.' } }];
    if (path === '/v1/integrations/briefcase/share-check') return [200, { saved: contacts.get(json().recipient)?.has(json().sender) ?? false }];
    const book = contacts.get(proof.person.uuid);
    if (path === '/v1/me') return [200, summary(proof.person)];
    if (path === '/v1/lookup') {
      const person = everybody.find((p) => p.id === url.searchParams.get('q') || p.uuid === url.searchParams.get('q'));
      return person ? [200, summary(person)] : [404, { error: { message: 'No such account.' } }];
    }
    if (path.startsWith('/v1/photos/')) return [200, png()];
    if (path === '/v1/contacts' && request.method === 'POST') {
      const wish = json();
      if (!proof.scopes.includes('contacts.write')) return [403, { error: { message: 'Read only.' } }];
      book.set(wish.id, wish);
      return [201, contact(wish.id, wish)];
    }
    if (path === '/v1/contacts') return [200, { items: [...book].map(([uuid, saved]) => contact(uuid, saved)), total: book.size }];
    const saved = book.get(path.split('/').pop());
    return saved ? [200, saved] : [404, { error: { message: 'Not a contact.' } }];
  }
  return [404, { error: { code: 'not_found', message: `The stand-in has no answer for ${key}` } }];
}

createServer(async (request, response) => {
  const parts = [];
  for await (const part of request) parts.push(part);
  let status, value;
  try { [status, value] = await answer(request, Buffer.concat(parts)); } catch (error) { [status, value] = [500, { error: { message: String(error) } }]; }
  if (status >= 400 && status !== 404) console.log(status, request.method, request.url);
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
  response.writeHead(status, { 'content-type': Buffer.isBuffer(value) ? 'image/png' : typeof value === 'string' ? 'text/xml' : 'application/json', 'content-length': bytes.length }).end(bytes);
}).listen(PORT, '127.0.0.1');

if (existsSync('/test/outside.key')) {
  createSecureServer({ key: readFileSync('/test/outside.key'), cert: readFileSync('/test/outside.crt') }, async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    let value;
    if (request.headers.host.startsWith('api.postmarkapp.com')) {
      const email = { id: body.Metadata?.invitation_id, to: body.To, by: request.headers['x-postmark-server-token'], at: Date.now(), answered: false };
      emails.push(email);
      response.on('finish', () => { email.answered = true; });
      await sleep(emailsTake);
      value = { ErrorCode: 0 };
    } else {
      searches.push({ by: request.headers['x-goog-api-key'], text: body.content.parts[0].text });
      value = { embedding: { values: Array.from({ length: body.output_dimensionality }, (_, i) => (i % 7 + 1) / 10) } };
    }
    if (!request.socket.destroyed) response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  }).listen(443, '127.0.0.1');
}
