// Every call of the API, against one copy: as it is meant, without a sign-in, with somebody else's sign-in, and with
// wrong input. The list of calls comes from the server itself, so a new call without a test fails here.
import { CUSTOMER, PORTS, call, check, describe, direct, end, file, folder, form, host, objects, one, part, people, picture, proof, randomBytes, randomUUID, sha, sql, start, sleep, token, until, upload, webhook, NEIGHBOURS } from './kit.mjs';

const MB = 1 << 20;
const never = randomUUID();                       // an id nothing has
const ok = [200, 201, 202, 204];
const hidden = [403, 404];
const wrongInput = [400, 404, 406, 409, 413, 415, 416, 422];
const all = ['briefcase.uploads.reserve', 'briefcase.uploads.commit', 'briefcase.uploads.status', 'briefcase.uploads.cancel', 'briefcase.folders.create',
  'briefcase.entries.list', 'briefcase.entries.trash', 'briefcase.files.read', 'briefcase.invitations.create', 'briefcase.link_access.update'];
let serial = 0;
const fresh = (kind = 'txt') => `f${serial += 1}.${kind}`;

await start('api1'); await start('worker1');
const version = await call('GET', '/version');
const operations = new Map(version.json.operations.map((o) => [o.id, o]));
const top = await folder('ada', 'Api');
const doc = await file('ada', 'read me.txt', Buffer.from('hello there'), { fields: { parent_id: top.id } });
await upload('ada', 'read me.txt', Buffer.from('hello again'), { fields: { parent_id: top.id } });
const bens = await folder('ben', 'Bens');
const newFile = (more = {}, who = 'ada') => file(who, fresh(), Buffer.from('x'.repeat(20)), { ...more, fields: { ...(who === 'ada' ? { parent_id: top.id } : {}), ...more.fields } });
const app = await proof('ada', all), evesApp = await proof('eve', all);

// One stored file in an archive, written by hand.
function zip(name, bytes) {
  const crc = (() => { let c, crcs = ~0; for (const b of bytes) { c = (crcs ^ b) & 255; for (let k = 0; k < 8; k += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crcs = (crcs >>> 8) ^ c; } return ~crcs >>> 0; })();
  const head = Buffer.alloc(26); head.writeUInt16LE(20, 0); head.writeUInt32LE(crc, 10); head.writeUInt32LE(bytes.length, 14); head.writeUInt32LE(bytes.length, 18); head.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04'), head, Buffer.from(name), bytes]);
  const central = Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), head, Buffer.alloc(14), Buffer.from(name)]);
  central.writeUInt32LE(0, 42);
  const tail = Buffer.alloc(18); tail.writeUInt16LE(1, 4); tail.writeUInt16LE(1, 6); tail.writeUInt32LE(central.length, 8); tail.writeUInt32LE(local.length, 12);
  return Buffer.concat([local, central, Buffer.from('PK\x05\x06'), tail]);
}
const manifest = (bytes, name) => ({ operation_id: randomUUID(), parent_path: '', name, content_type: 'application/octet-stream', size: bytes.length, sha256: sha(bytes) });
const reserve = async (bytes, who = app) => {
  const wish = manifest(bytes, fresh('bin'));
  const answer = await call('POST', '/obo/uploads/reserve', { proof: who, json: wish });
  if (answer.status !== 200) throw new Error(describe(answer));
  return { ...answer.json, operation_id: wish.operation_id, bytes };
};
const capable = (upload) => ({ 'x-briefcase-upload-capability': upload.capability });
const send = (upload, more = {}) => call('PUT', `/obo/uploads/${upload.upload_id}/content`, { body: upload.bytes, headers: { ...capable(upload), 'content-type': 'application/octet-stream' }, ...more });
const share = async (who, entry, to, more = {}) => call('POST', `/entries/${entry}/permissions`, { as: who, json: { principal: { type: to === 'scout' ? 'silicon' : 'carbon', id: people[to] }, access: ['read'], ...more } });
const appFile = async (issuer = app, name = fresh()) => {
  const it = await reserve(Buffer.from('from the app'), issuer);
  const sent = await send(it); if (sent.status !== 200) throw new Error(describe(sent));
  const done = await call('POST', '/obo/uploads/commit', { proof: issuer, json: { operation_id: it.operation_id, upload_id: it.upload_id } });
  if (done.status !== 200) throw new Error(describe(done));
  void name; return done.json.published_entry_id;
};
const review = async () => {
  await call('PUT', `/accounts/${people.ada}/incoming-shares`, { as: 'ada', json: { allow_from_anyone: false } });
  const entry = await newFile({}, 'eve'); const asked = await share('eve', entry.id, 'ada');
  if (asked.status !== 202) throw new Error(`no review: ${describe(asked)}`);
  const list = await call('GET', `/accounts/${people.ada}/share-review`, { as: 'ada' });
  return list.json.items[0].id;
};

// For each call: `make` prepares what it works on and gives its parameters; `path` fills {names}; `stranger` says what
// somebody else gets ('own' for their own, empty answer); `wrong` are changes that must be refused.
const id = (value) => ({ path: { entry_id: value } });
const cases = {
  readApiVersion: { public: true, wrong: [{ headers: { 'briefcase-supported-api-versions': 'v99' } }] },
  readAccountsInfo: { public: true },
  readAccount: { stranger: 'own' },
  listDrives: { stranger: 'own' },
  listRecipients: { stranger: 'own' },
  resolveRecipient: { make: () => ({ query: 'id=c:ben' }), stranger: 'own', wrong: [{ query: 'id=nonsense' }, { query: '' }] },
  connectContacts: { make: () => ({ json: { enabled: true } }), stranger: 'own', wrong: [{ json: { enabled: 'yes' } }] },
  listContacts: { stranger: 'own' },
  saveContact: { make: () => ({ json: { id: 'c:ben', name: 'Ben of tests', trust: 3 } }), stranger: 'skip', wrong: [{ json: { id: 'c:nobody-at-all', name: 'x', trust: 3 } }, { json: { name: 'x' } }] },
  readContactPhoto: { make: () => ({ path: { id: randomUUID() } }), stranger: 'skip', wrong: [{ path: { id: 'no-uuid' } }] },
  listOrganizations: { stranger: 'own' },
  readOrganization: { make: () => ({ path: { org: 'example' } }), wrong: [{ path: { org: 'unknown' } }] },
  manageOrganization: { make: () => ({ path: { org: 'example' }, json: { action: 'update', name: 'Example' } }), wrong: [{ json: {} }, { json: { action: 'team_create' } }] },
  listSharedWithMe: { stranger: 'own', wrong: [{ query: 'cursor=nonsense' }] },
  readIncomingShares: { make: () => ({ path: { account: people.ada } }), wrong: [{ path: { account: 'nobody' } }] },
  setIncomingShares: { make: () => ({ path: { account: people.ada }, json: { allow_from_anyone: true } }), wrong: [{ json: { allow_from_anyone: 'x' } }] },
  listAccountNotifications: { make: () => ({ path: { account: people.scout } }), wrong: [{ path: { account: 'nobody' } }] },
  listSharedWithAccount: { make: () => ({ path: { account: people.scout } }), wrong: [{ path: { account: 'nobody' } }, { query: 'cursor=nonsense' }, { query: 'limit=0' }] },
  listAccountRecipients: { make: () => ({ path: { account: people.scout } }), wrong: [{ path: { account: 'nobody' } }] },
  listShareReview: { make: () => ({ path: { account: people.ada } }), wrong: [{ query: 'cursor=nonsense' }] },
  decideShareReview: { make: async () => ({ path: { account: people.ada, id: await review() }, json: { decision: 'accept' } }), wrong: [{ json: { decision: 'maybe' } }, { path: { account: people.ada, id: never } }] },
  allowReviewSender: { make: () => ({ path: { account: people.ada, sender: people.ben } }), wrong: [{ path: { account: people.ada, sender: 'nobody' } }] },
  removeReviewSender: { make: () => ({ path: { account: people.ada, sender: people.ben } }), wrong: [{ path: { account: people.ada, sender: 'nobody' } }] },
  listSiliconAllowedAccounts: { make: () => ({ path: { silicon: people.scout } }), wrong: [{ path: { silicon: 'nobody' } }] },
  allowAccountToShareWithSilicon: { make: () => ({ path: { silicon: people.scout, account: people.ben } }), wrong: [{ path: { silicon: people.scout, account: 'nobody' } }] },
  disallowAccountToShareWithSilicon: { make: () => ({ path: { silicon: people.scout, account: people.ben } }), wrong: [{ path: { silicon: 'nobody', account: people.ben } }] },
  listEntries: { make: () => ({ query: `parent_id=${top.id}` }), wrong: [{ query: 'parent_id=no-uuid' }, { query: 'limit=0' }] },
  createFolder: { make: () => ({ json: { name: fresh('dir'), parent_id: top.id } }), wrong: [{ json: { name: '' } }, { json: { name: 'a/b' } }, { json: { name: 'x', parent_id: never } }, { raw: '{' }] },
  getEntry: { make: () => id(doc.id), wrong: [id(never), id('no-uuid')] },
  updateEntry: { make: async () => ({ ...id((await newFile()).id), json: { name: fresh() } }), wrong: [{ json: { name: '' } }, { json: { parent_id: never } }] },
  moveEntryToBin: { make: async () => id((await newFile()).id), wrong: [id(never)] },
  readEntryContent: { make: () => id(doc.id), wrong: [{ headers: { range: 'bytes=900-' } }, id(never)] },
  downloadEntry: { make: () => id(doc.id), wrong: [id(never)] },
  uploadFile: { make: () => { const name = fresh(); return { form: () => form({ parent_id: top.id }, name, Buffer.from('new')) }; },
    wrong: [{ form: () => form({ parent_id: never }, 'x.txt', Buffer.from('x')) }, { form: () => form({ parent_id: top.id }, '', Buffer.from('')) }, { form: () => { const f = new FormData(); f.append('parent_id', top.id); return f; } }, { form: () => form({ parent_id: top.id, self_destruct_minutes: 0 }, 'x.txt', Buffer.from('x')) }] },
  uploadFileDirectly: { make: () => ({ json: { parent_id: top.id, name: fresh('bin'), size: 9 * MB, sha256: 'a'.repeat(64), part_sha256: ['a'.repeat(64), 'b'.repeat(64)] } }),
    wrong: [{ json: { parent_id: top.id, name: 'x', size: 9 * MB, sha256: 'a'.repeat(64), part_sha256: ['a'.repeat(64)] } }, { json: { parent_id: top.id, name: 'x', size: -1, sha256: 'a', part_sha256: [] } }] },
  createUploadTicket: { stranger: 'own' },
  listPermissions: { make: () => id(doc.id), wrong: [id(never)] },
  grantPermission: { make: async () => ({ ...id((await newFile()).id), json: { principal: { type: 'silicon', id: people.scout }, access: ['read'] } }),
    wrong: [{ json: { principal: { type: 'carbon', id: 'nobody' }, access: ['read'] } }, { json: { principal: { type: 'carbon', id: people.ben }, access: ['own'] } }] },
  revokePermission: { make: async () => { const f = await newFile(); const grant = await share('ada', f.id, 'scout'); return { path: { entry_id: f.id, grant_id: grant.json.id } }; }, wrong: [{ path: { entry_id: doc.id, grant_id: never } }] },
  inspectEffectivePermissions: { make: () => ({ json: { entry_ids: [doc.id], paths: ['Api'] } }), stranger: 'own', theirs: (answer) => answer.status === 200 && answer.json.items.length === 0, wrong: [{ json: { entry_ids: ['x'] } }] },
  searchFiles: { make: () => ({ query: 'q=hello' }), stranger: 'own', wrong: [{ query: '' }] },
  submitReport: { make: () => ({ json: { message: 'only a test' } }), stranger: 'own', wrong: [{ json: { message: '' } }] },
  listNotifications: { stranger: 'own' },
  readNotifications: { stranger: 'own' },
  listEntryActivity: { make: () => id(doc.id), wrong: [id(never)] },
  listVersions: { make: () => id(doc.id), wrong: [id(never), { query: 'cursor=nonsense' }] },
  readEntryPreview: { make: async () => { await until('a picture', 60, async () => (await call('GET', `/entries/${doc.id}/preview`, { as: 'ada' })).status === 200); return id(doc.id); }, wrong: [id(never)] },
  restoreVersion: { make: async () => ({ path: { entry_id: doc.id, version_id: (await call('GET', `/entries/${doc.id}/versions`, { as: 'ada' })).json.items.at(-1).id } }), wrong: [{ path: { entry_id: doc.id, version_id: never } }] },
  readOrganizationUsage: { stranger: 'own', wrong: [{ query: 'drive=c:nobody-at-all' }] },
  readStorageUsage: { stranger: 'own' },
  listBin: { stranger: 'own', wrong: [{ query: 'cursor=nonsense' }] },
  restoreEntry: { make: async () => { const f = await newFile(); await call('DELETE', `/entries/${f.id}`, { as: 'ada' }); return id(f.id); }, wrong: [id(never), id(doc.id)] },
  configureOrganizationBucket: { make: () => ({ json: { bucket_name: CUSTOMER, region: 'us-east-1', role_arn: 'arn:aws:iam::123456789012:role/briefcase', prefix: 'files', aws_account_id: '123456789012', encryption_mode: 'sse_s3' } }), stranger: 'skip', as: 'eve',
    wrong: [{ json: { bucket_name: 'X', region: 'us-east-1', role_arn: 'no', prefix: 'files', aws_account_id: '1', encryption_mode: 'sse_s3' } }] },
  resolvePermanentUrl: { nobody: [404], make: () => ({ path: { owner: 'c:ada', path: 'Api/read me.txt' }, query: 'disposition=inline' }), wrong: [{ path: { owner: 'c:ada', path: 'Api/nothing' }, query: '' }] },
  resolveDriveTop: { make: () => ({ path: { owner: 'c:ada' } }), wrong: [{ path: { owner: 'c:nobody-at-all' } }] },
  // The address from before people had ids. A visitor sees only what has a link, so this file does not exist for them.
  resolveLegacyPermanentUrl: { root: true, nobody: [404], make: () => ({ path: { org_id: people.ada, path: 'Api/read me.txt' }, query: 'disposition=inline' }), wrong: [{ path: { org_id: 'old-org', path: 'x.txt' } }] },
  listArchiveContents: { make: async () => id((await file('ada', fresh('zip'), zip('inside.txt', Buffer.from('in it')), { fields: { parent_id: top.id }, type: 'application/zip' })).id), wrong: [id(doc.id)] },
  listInvitations: { make: () => id(doc.id), wrong: [id(never)] },
  createInvitation: { make: async () => ({ ...id((await newFile()).id), json: { principal: { type: 'carbon', id: 'c:ben' }, access: ['read'], expires_in_minutes: 60 } }), wrong: [{ json: { principal: { type: 'email', id: 'a@b.example' }, access: ['read'] } }, { json: {} }] },
  changeExpiringShare: { make: async () => ({ path: await invited(), json: { expires_in_minutes: 90 } }), wrong: [{ json: { expires_in_minutes: 0 } }, { path: { entry_id: doc.id, grant_id: never } }] },
  revokeInvitation: { make: async () => ({ path: await invited() }), wrong: [{ path: { entry_id: doc.id, grant_id: never } }] },
  makeEntryPermanent: { make: async () => id((await newFile({ fields: { self_destruct_minutes: 60 } })).id), wrong: [id(never)] },
  readLinkAccess: { make: () => id(doc.id), wrong: [id(never)] },
  setLinkAccess: { make: async () => ({ ...id((await newFile()).id), json: { enabled: true } }), wrong: [{ json: { enabled: 'x' } }] },
  listEntryLogs: { make: () => id(doc.id), wrong: [id(never), { query: 'limit=0' }] },
  readPublicEntry: { public: true, make: async () => { const f = await newFile(); await call('PUT', `/entries/${f.id}/link-access`, { as: 'ada', json: { enabled: true } }); return { path: { owner: 'c:ada', path: `Api/${f.name}` } }; }, wrong: [{ path: { owner: 'c:ada', path: 'Api/read me.txt' } }] },
  createFileOnBehalfOfMember: { proof: true, make: () => ({ json: {} }), expect: [410], open: true },
  reserveDelegatedUpload: { proof: true, make: () => ({ json: manifest(Buffer.from('abc'), fresh()) }), stranger: 'own', wrong: [{ json: { ...manifest(Buffer.from('abc'), 'x'), sha256: 'no' } }, { json: { ...manifest(Buffer.from('abc'), 'x'), parent_path: 'not/there' } }] },
  transferDelegatedUpload: { capability: true, make: async () => { const u = await reserve(Buffer.from('some bytes')); return { path: { upload_id: u.upload_id }, body: u.bytes, headers: { ...capable(u), 'content-type': 'application/octet-stream' } }; }, wrong: [{ body: Buffer.from('some other bytes') }] },
  transferDelegatedUploadDirectly: { capability: true, make: async () => { const u = await reserve(randomBytes(9 * MB)); return { path: { upload_id: u.upload_id }, json: { part_sha256: [sha(u.bytes.subarray(0, 8 * MB)), sha(u.bytes.subarray(8 * MB))] }, headers: capable(u) }; }, wrong: [{ json: { part_sha256: ['x'] } }] },
  getDelegatedUploadStatus: { proof: true, make: async () => ({ json: { operation_id: (await reserve(Buffer.from('s'))).operation_id } }), wrong: [{ json: { operation_id: never } }] },
  commitDelegatedUpload: { proof: true, make: async () => { const u = await reserve(Buffer.from('c')); await send(u); return { json: { operation_id: u.operation_id, upload_id: u.upload_id } }; }, wrong: [{ json: { operation_id: never, upload_id: never } }] },
  cancelDelegatedUpload: { proof: true, make: async () => ({ json: { operation_id: (await reserve(Buffer.from('x'))).operation_id } }), wrong: [{ json: { operation_id: 'x' } }] },
  createFolderOnBehalfOfMember: { proof: true, make: () => ({ json: { operation_id: randomUUID(), parent_path: '', name: fresh('dir') } }), stranger: 'own', wrong: [{ json: { operation_id: randomUUID(), parent_path: '', name: 'a/b' } }] },
  listEntriesOnBehalfOfMember: { proof: true, make: () => ({ json: {} }), stranger: 'own', wrong: [{ json: { parent_id: 'x' } }] },
  readFileOnBehalfOfMember: { proof: true, make: async () => ({ json: { entry_id: await appFile() } }), wrong: [{ json: { entry_id: doc.id } }, { json: { entry_id: never } }] },
  trashEntryOnBehalfOfMember: { proof: true, make: async () => ({ json: { operation_id: randomUUID(), entry_id: await appFile() } }), wrong: [{ json: { operation_id: randomUUID(), entry_id: doc.id } }] },
  inviteOnBehalfOfMember: { proof: true, make: async () => ({ json: { operation_id: randomUUID(), entry_id: await appFile(), invitation: { principal: { type: 'silicon', id: 'si:scout' }, access: ['read'] } } }), wrong: [{ json: { operation_id: randomUUID(), entry_id: doc.id, invitation: { principal: { type: 'silicon', id: 'si:scout' }, access: ['read'] } } }] },
  setLinkAccessOnBehalfOfMember: { proof: true, make: async () => ({ json: { operation_id: randomUUID(), entry_id: await appFile(), enabled: true } }), wrong: [{ json: { operation_id: randomUUID(), entry_id: doc.id, enabled: true } }] },
};
async function invited() {
  const f = await newFile();
  const answer = await call('POST', `/entries/${f.id}/invitations`, { as: 'ada', json: { principal: { type: 'silicon', id: 'si:scout' }, access: ['read'], expires_in_minutes: 60 } });
  if (![201, 202].includes(answer.status)) throw new Error(describe(answer));
  return { entry_id: f.id, grant_id: answer.json.id };
}

const ask = (operation, given, who = {}) => {
  let path = operation.path.replace(/\{(\w+)\}/g, (_, name) => String(given.path?.[name]).split('/').map(encodeURIComponent).join('/'));
  if (given.query) path += `?${given.query}`;
  if (cases[operation.id].root) path = `http://127.0.0.1:${PORTS.api1}${path}`;
  const headers = { ...given.headers, ...who.headers, ...(given.raw && { 'content-type': 'application/json' }) };
  return call(operation.method, path, { ...who, headers, json: given.form || given.raw || given.body ? undefined : given.json, body: given.form?.() ?? given.raw ?? given.body });
};

await part('there is a test for every call of the server', async () => {
  check('the server tells its calls', operations.size >= 75, operations.size);
  check('none is missing here', [...operations.keys()].every((o) => cases[o]), [...operations.keys()].filter((o) => !cases[o]));
  check('none is here that the server does not have', Object.keys(cases).every((o) => operations.has(o)), Object.keys(cases).filter((o) => !operations.has(o)));
});

for (const [name, test] of Object.entries(cases)) {
  const operation = operations.get(name);
  if (!operation) continue;
  await part(`${operation.method} ${operation.path}`, async () => {
    const given = await (test.make?.() ?? {});
    const me = test.public || test.capability ? {} : test.proof ? { proof: app } : { as: test.as ?? 'ada' };
    const notMe = test.proof ? { proof: evesApp } : { as: 'eve' };
    if (test.capability) {
      const nobody = await ask(operation, { ...given, headers: { ...given.headers, 'x-briefcase-upload-capability': 'f'.repeat(64) } });
      check('with a made-up capability', [401, 404].includes(nobody.status), describe(nobody));
      const without = await ask(operation, { ...given, headers: {} });
      check('without one', [400, 401, 404].includes(without.status), describe(without));
    } else if (!test.public && !test.open) {
      const nobody = await ask(operation, given);
      check('without a sign-in', (test.nobody ?? [401]).includes(nobody.status) && !nobody.bytes.includes('hello'), describe(nobody));
      const forged = await ask(operation, given, { headers: { authorization: test.proof ? 'Proof sap_made_up' : 'Bearer not-a-jwt' } });
      check('with a forged one', forged.status === 401, describe(forged));
      if (test.stranger !== 'skip') {
        const stranger = await ask(operation, given, notMe);
        const text = stranger.bytes.toString();
        if (test.stranger === 'own') check('somebody else gets only their own', test.theirs ? test.theirs(stranger) : stranger.status < 500 && !text.includes(doc.id) && !text.includes('hello') && !text.includes(top.id), describe(stranger));
        else check('somebody else gets nothing', hidden.includes(stranger.status), describe(stranger));
      }
    }
    for (const change of test.wrong ?? []) {
      const base = change.json || change.form || change.raw || change.body ? { path: given.path, headers: given.headers } : given;
      const refused = await ask(operation, { ...base, ...change }, me);
      check(`wrong input ${JSON.stringify({ ...change, body: undefined }).slice(0, 90)}`, wrongInput.includes(refused.status) && typeof refused.code === 'string', describe(refused));
    }
    const answer = await ask(operation, given, me);
    check('as it is meant', (test.expect ?? ok).includes(answer.status), describe(answer));
  });
}

await part('calls beside the list', async () => {
  for (const path of ['/healthz', '/readyz']) check(path, (await call('GET', path)).status === 200);
  check('an unknown address', (await call('GET', '/nothing-here', { as: 'ada' })).status === 404);
  check('an unknown method', (await call('DELETE', '/version')).status === 405);
});

await part('an account and its custodian read its notifications, shares and people', async () => {
  const fromBen = await file('ben', 'for-scout-from-ben.txt', Buffer.from('ben only for scout'), { fields: { parent_id: bens.id } });
  const fromAda = await file('ada', 'for-scout-from-ada.txt', Buffer.from('ada for scout'), { fields: { parent_id: top.id } });
  const fromScout = await file('scout', 'from-scout.txt', Buffer.from('made by scout'));
  check('ben shares with scout', (await share('ben', fromBen.id, 'scout')).status === 201);
  check('ada shares with scout', (await share('ada', fromAda.id, 'scout')).status === 201);
  check('scout shares with ben', (await share('scout', fromScout.id, 'ben')).status === 201);

  const view = (account, kind, query = '') => `/accounts/${account}/${kind}${query && `?${query}`}`;
  const kinds = ['notifications', 'shared', 'recipients'];

  // Notifications: custodian and account see the same unread inbox, and reading never marks it read.
  const custInbox = await call('GET', view(people.scout, 'notifications'), { as: 'ada' });
  const byIdInbox = await call('GET', view('si:scout', 'notifications'), { as: 'ada' });
  const ownInbox = await call('GET', view(people.scout, 'notifications'), { as: 'scout' });
  const scoutDirect = await call('GET', '/notifications', { as: 'scout' });
  const hasNotice = (inbox, entryId) => inbox.json?.items?.some((item) => item.kind === 'access_granted' && item.subject?.entry_id === entryId);
  check('custodian sees the new notifications', custInbox.status === 200 && custInbox.json.unread_count >= 2 && hasNotice(custInbox, fromBen.id) && hasNotice(custInbox, fromAda.id), describe(custInbox));
  check('public id gives the same inbox', byIdInbox.status === 200 && JSON.stringify(byIdInbox.json) === JSON.stringify(custInbox.json), describe(byIdInbox));
  check('the account gets the same inbox, still unread', ownInbox.status === 200 && JSON.stringify(ownInbox.json) === JSON.stringify(custInbox.json) && JSON.stringify(scoutDirect.json) === JSON.stringify(custInbox.json), describe(ownInbox));

  // Shared: both see the shares, custodian gets can_open only for what it can already open, and pages work.
  const custShared = await call('GET', view(people.scout, 'shared'), { as: 'ada' });
  const ownShared = await call('GET', view(people.scout, 'shared'), { as: 'scout' });
  const findShared = (res, entryId) => res.json?.items?.find((item) => item.entry?.id === entryId);
  const benForCust = findShared(custShared, fromBen.id), adaForCust = findShared(custShared, fromAda.id);
  const benForOwn = findShared(ownShared, fromBen.id), adaForOwn = findShared(ownShared, fromAda.id);
  check('custodian sees both shares with right access flags', custShared.status === 200
    && benForCust?.owner?.uuid === people.ben && benForCust.can_open === false && benForCust.shared_by?.some((p) => p.uuid === people.ben)
    && adaForCust?.owner?.uuid === people.ada && adaForCust.can_open === true, describe(custShared));
  check('custodian still cannot open a share meant only for the silicon', (await call('GET', `/entries/${fromBen.id}`, { as: 'ada' })).status === 404);
  const activity = await call('GET', `/entries/${fromBen.id}/activity`, { as: 'ben' });
  check('custodian looking left no read by the silicon', activity.status === 200 && !activity.bytes.toString().includes(people.scout), describe(activity));
  check('the account sees both shares as openable', ownShared.status === 200 && benForOwn?.can_open === true && adaForOwn?.can_open === true, describe(ownShared));
  for (const [label, who, expected] of [['custodian', 'ada', custShared.json.items], ['account', 'scout', ownShared.json.items]]) {
    const pagedIds = [];
    let cursor = '', pages = 0;
    for (let round = 0; round < 30; round += 1) {
      const page = await call('GET', view(people.scout, 'shared', `limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), { as: who });
      pages += 1;
      if (page.status !== 200 || page.json.items.length > 1) { check(`${label} shared page ${pages} is valid`, false, describe(page)); break; }
      pagedIds.push(...page.json.items.map((item) => item.entry.id));
      if (!page.json.next_cursor) break;
      cursor = page.json.next_cursor;
    }
    const allIds = expected.map((item) => item.entry.id);
    check(`${label} limit and cursor walk every share once in order`, pages >= 2 && allIds.length >= 2 && JSON.stringify(pagedIds) === JSON.stringify(allIds) && new Set(pagedIds).size === pagedIds.length, { pages, pagedIds, allIds });
  }

  // Recipients: both see who it shared with and received shares from.
  const custPeople = await call('GET', view(people.scout, 'recipients'), { as: 'ada' });
  const ownPeople = await call('GET', view(people.scout, 'recipients'), { as: 'scout' });
  const peer = (res, uuid) => res.json?.items?.find((item) => item.uuid === uuid);
  const benPeer = peer(custPeople, people.ben), adaPeer = peer(custPeople, people.ada);
  check('custodian sees the account recipients', custPeople.status === 200
    && benPeer?.id === 'c:ben' && benPeer.invited >= 1 && benPeer.received >= 1
    && adaPeer?.id === 'c:ada' && adaPeer.received >= 1
    && !peer(custPeople, people.eve), describe(custPeople));
  check('the account gets the same recipients', ownPeople.status === 200 && JSON.stringify(ownPeople.json) === JSON.stringify(custPeople.json), describe(ownPeople));

  // Refusals: stranger and non-custodian sharer match neighbouring calls and learn nothing; without a token is 401.
  const secrets = [fromBen.id, fromAda.id, fromBen.name, fromAda.name, fromScout.id, fromScout.name, people.ada, 'c:ada', people.ben, 'c:ben'];
  const leaksNothing = (res) => secrets.every((s) => !res.bytes.toString().includes(s));
  const neighbourScout = await call('GET', view(people.scout, 'incoming-shares'), { as: 'eve' });
  const neighbourAda = await call('GET', view(people.ada, 'incoming-shares'), { as: 'scout' });
  for (const kind of kinds) {
    const anon = await call('GET', view(people.scout, kind));
    check(`${kind} without a token is 401`, anon.status === 401 && leaksNothing(anon), describe(anon));
    for (const [label, who] of [['stranger', 'eve'], ['sharer who is not custodian', 'ben']]) {
      const refused = await call('GET', view(people.scout, kind), { as: who });
      check(`${kind} refuses ${label} like neighbouring calls`, hidden.includes(refused.status) && refused.status === neighbourScout.status && refused.code === neighbourScout.code && leaksNothing(refused), describe(refused));
    }
    const ownCarbon = await call('GET', view(people.ada, kind), { as: 'ada' });
    check(`${kind} works for a carbon itself`, ownCarbon.status === 200 && !ownCarbon.bytes.toString().includes(fromBen.id), describe(ownCarbon));
    const reversed = await call('GET', view(people.ada, kind), { as: 'scout' });
    check(`${kind} refuses a silicon reading its custodian`, hidden.includes(reversed.status) && reversed.status === neighbourAda.status && reversed.code === neighbourAda.code && !reversed.bytes.toString().includes(doc.id) && !reversed.bytes.toString().includes(fromAda.id), describe(reversed));
  }
});

await part('messages from Accounts', async () => {
  const profile = { uuid: people.ben, membership_id: `briefcase:${people.ben}`, reason: 'stk_rotated' };
  check('a signed one is taken', (await webhook('account.updated', { uuid: people.ben, changed: [] })).status === 204);
  check('a wrong signature is refused', (await webhook('membership.signed_out', profile, { secret: 'another-secret' })).status === 401);
  check('and changed nothing', (await call('GET', '/me', { as: 'ben' })).status === 200);
  const event = randomUUID();
  check('a sign-out is taken', (await webhook('membership.signed_out', profile, { id: event })).status === 204);
  check('the old sign-in does not work any more', (await call('GET', '/me', { as: 'ben' })).status === 401);
  await sleep(1100);
  const { token: renewed } = await (await fetch(`${NEIGHBOURS}/test/token`, { method: 'POST', body: '{"who":"ben"}' })).json();
  const mine = () => call('GET', '/me', { headers: { authorization: `Bearer ${renewed}` } });
  check('a new one works', (await mine()).status === 200);
  check('the same message again is taken', (await webhook('membership.signed_out', profile, { id: event })).status === 204);
  check('and does nothing twice', (await mine()).status === 200);
});

await part('an app that is not ours turns links on and off only in its own folder', async () => {
  const mine = await appFile(), other = await appFile(await proof('ada', all, 'scribe'));
  const link = (entry_id, enabled = true, by = app) => call('POST', '/obo/link-access', { proof: by, json: { operation_id: randomUUID(), entry_id, enabled } });
  const isPublic = async (entry) => (await call('GET', `/entries/${entry}/link-access`, { as: 'ada' })).json.effective;
  check('on', (await link(mine)).status === 200 && await isPublic(mine));
  check('off', (await link(mine, false)).status === 200 && !await isPublic(mine));
  for (const [what, entry] of [['a file outside', doc.id], ['a file of another app', other]]) {
    const refused = await link(entry);
    check(`${what} does not exist for it`, refused.status === 404, describe(refused));
    check('and stays private', !await isPublic(entry));
  }
  const parent = (await call('GET', `/entries/${mine}`, { as: 'ada' })).json.parent_id;
  const whole = await link(parent);
  check('the folder itself is protected', whole.code === 'protected_folder', describe(whole));
  const less = await link(mine, true, await proof('ada', all.filter((s) => s !== 'briefcase.link_access.update')));
  check('without the right it is refused', [401, 403].includes(less.status), describe(less));
});

const sizes = {};
await part('files of all sizes go in and come out', async () => {
  const read = async (id, query, headers) => {
    const answer = await call('GET', `/entries/${id}/content${query}`, { as: 'ada', headers });
    if (answer.status !== 307) return answer;
    const straight = await fetch(answer.headers.get('location'), { headers });
    return { status: straight.status, bytes: Buffer.from(await straight.arrayBuffer()), straight: true };
  };
  for (const [name, size, way] of [['empty', 0, 'one'], ['tiny', 11, 'one'], ['just 8 MB', 8 * MB, 'one'], ['over 8 MB', 8 * MB + 1, 'one'], ['30 MB', 30 * MB, 'one'], ['over 100 MB', 120 * MB + 3, 'one'], ['9 MB in parts', 9 * MB, 'parts'], ['over 100 MB in parts', 130 * MB + 7, 'parts']]) {
    const bytes = randomBytes(size), file = `${name}.bin`, fields = { parent_id: top.id };
    const sent = way === 'one' ? await upload('ada', file, bytes, { fields }) : await direct('ada', file, bytes, { fields });
    if (!check(`${name} goes in`, sent.status === 201 && sent.json.size === size, describe(sent))) continue;
    sizes[name] = { id: sent.json.id, sum: sha(bytes), size };
    for (const query of ['', '?direct=true']) {
      const back = await read(sent.json.id, query);
      check(`${name} comes out${query && ', straight when it is large'}`, back.status === 200 && sha(back.bytes) === sha(bytes), `${back.status} ${back.bytes.length}`);
      if (size > 100) {
        const range = await read(sent.json.id, query, { range: `bytes=${size - 50}-` });
        check(`the end of ${name}${query}`, range.status === 206 && range.bytes.equals(bytes.subarray(size - 50)), range.status);
      }
    }
  }
  const page = randomBytes(70), image = await upload('ada', 'photo.png', picture(), { fields: { parent_id: top.id }, type: 'image/png' });
  check('a picture', image.status === 201 && page.length === 70);
});

await part('after a restart with nothing kept everything is still there', async () => {
  const look = async () => JSON.stringify(await Promise.all(['/me', '/drives', `/entries?parent_id=${top.id}&limit=100`, `/entries/${doc.id}/versions`, `/entries/${doc.id}/permissions`, '/bin', '/usage', '/notifications', '/contacts',
    `/accounts/${people.ada}/incoming-shares`, `/accounts/${people.ada}/share-review`,
    `/accounts/${people.scout}/notifications`, `/accounts/${people.scout}/shared`, `/accounts/${people.scout}/recipients`].map(async (path) => { const a = await call('GET', path, { as: 'ada' }); return [path, a.status, a.json]; })));
  let last;
  await until('the worker is done', 60, async () => {
    const a = await look(); await sleep(1500); const b = await look(); last = [a, b]; return a === b;
  }).catch((error) => {
    if (last) {
      const [a, b] = last.map((value) => JSON.parse(value));
      error.message += `: changing ${a.flatMap((row, i) => JSON.stringify(row) === JSON.stringify(b[i]) ? [] : [row[0]]).join(', ')}`;
    }
    throw error;
  });
  const before = await look();
  for (const name of ['api1', 'worker1']) { await host('term', name); check(`${name} ends well`, (await host('wait', name)).startsWith('0 ')); await host('remove', name); }
  for (const name of ['api1', 'worker1']) await start(name);
  const after = await look();
  check('the same answers with the same sign-in', before === after, [...before].findIndex((c, i) => c !== after[i]) >= 0 ? after.slice(Math.max(0, [...before].findIndex((c, i) => c !== after[i]) - 100)).slice(0, 300) : '');
  for (const [name, { id, sum }] of Object.entries(sizes)) check(`${name} is there`, sha((await call('GET', `/entries/${id}/content`, { as: 'ada' })).bytes) === sum);
});

await part('a bucket of a person stays theirs', async () => {
  // Eve gave us a bucket above. Even if ours had once had its name, her files are read there, with her rights.
  const entry = await file('eve', 'hers.txt', Buffer.from('hers'));
  const [place] = await objects(entry.id);
  check('her file is in her bucket', place.bucket_name === CUSTOMER, place);
  await start('api1', `BRIEFCASE_S3_FORMER_BUCKET=${CUSTOMER}`);
  const back = await call('GET', `/entries/${entry.id}/content`, { as: 'eve' });
  check('and read there', back.status === 200 && back.bytes.toString() === 'hers', describe(back));
  check('nobody else reads it', (await call('GET', `/entries/${entry.id}/content`, { as: 'ada' })).status === 404);
});

await part('nothing failed inside', async () => {
  for (const name of ['api1', 'worker1']) {
    const log = (await host('logs', name, '2000')).split('\n').filter((line) => /ERROR|panicked/.test(line));
    check(`${name} logged no error`, log.length === 0, log.slice(0, 5).join('\n'));
  }
});
void one; void objects;
end(450);
