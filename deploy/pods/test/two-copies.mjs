// Two copies of the API and two workers side by side behave like one (POD-STANDARD.md, "The two copies test").
// Requests that belong together go to different copies, and nothing waits for the other copy to notice: what one has
// saved or forbidden, the other must know at once. Then copies stop and die in the middle of their work.
import { PORTS, PRESENT, beginUpload, call, calls, check, checkFiles, describe, direct, emailsTake, end, failNext, file, folder, host, objects, one, outside, part, people, proof, randomBytes, randomUUID, sha, signInAgain, sleep, sql, start, until, upload, versions, webhook } from './kit.mjs';

const MB = 1 << 20, both = ['api1', 'api2'];
const turn = (n) => both[n % 2];
const many = (count, work) => Promise.all(Array.from({ length: count }, (_, n) => work(n)));
const list = (ids) => ids.map((id) => `'${id}'`).join(', ');
const twice = (all) => [...new Set(all.filter((value, i) => all.indexOf(value) !== i))];

await Promise.all(both.map((name) => start(name)));
const top = await folder('ada', 'Copies');
const fields = { parent_id: top.id };
const read = (id, at, as = 'ada') => call('GET', `/entries/${id}/content`, { as, at });
const usage = async (at = 'api1') => (await call('GET', '/usage', { as: 'ada', at })).json.storage.used_bytes;
const history = async (id, at = 'api1') => (await call('GET', `/entries/${id}/versions?limit=100`, { as: 'ada', at })).json.items;
const named = (name) => sql(`SELECT entry_id FROM briefcase.entries WHERE parent_id = '${top.id}' AND name = '${name}' AND deleted_at IS NULL`);
const share = (id, access, at, more = {}) => call('POST', `/entries/${id}/permissions`, { as: 'ada', at, json: { principal: { type: 'carbon', id: people.ben }, access, ...more } });
const LEFT = "objects in the bucket, left over in Briefcase's folder", THEIRS = "files in the database, in an account's own bucket, not checked";
const checkedBefore = await checkFiles();
/** For the parts after a failed one: both copies run again, so that one failure does not hide the next. */
const bothRun = async () => { for (const name of both) if (!await fetch(`http://127.0.0.1:${PORTS[name]}/readyz`).then((r) => r.ok, () => false)) await start(name); };

// ------------------------------------------------------------------ what one copy knows, the other knows

await part('what one copy saves, the other has at once', async () => {
  for (let n = 0; n < 10; n += 1) {
    const here = turn(n), there = turn(n + 1), name = `at once ${n}.bin`, first = randomBytes(3000 + n), second = randomBytes(4000 + n);
    const entry = await file('ada', name, first, { fields, at: here });
    check(`${name} is read`, (await read(entry.id, there)).bytes.equals(first));
    check(`${name}: so is a new version`, (await upload('ada', name, second, { fields, at: there })).json?.id === entry.id && (await read(entry.id, here)).bytes.equals(second));
    await call('PATCH', `/entries/${entry.id}`, { as: 'ada', at: here, json: { name: `renamed ${n}.bin` } });
    check(`${name}: so is its new name`, (await call('GET', `/entries/${entry.id}`, { as: 'ada', at: there })).json?.name === `renamed ${n}.bin`);
    await call('DELETE', `/entries/${entry.id}`, { as: 'ada', at: there });
    check(`${name}: in the bin it is gone`, (await read(entry.id, here)).status === 404);
    await call('POST', `/bin/${entry.id}/restore`, { as: 'ada', at: here });
    check(`${name}: taken out it is back`, (await read(entry.id, there)).bytes.equals(second));
  }
});

await part('rights given and taken at one copy count at the other at once', async () => {
  await call('PUT', `/accounts/${people.ben}/incoming-shares`, { as: 'ben', at: 'api2', json: { allow_from_anyone: true } });
  for (let n = 0; n < 10; n += 1) {
    const here = turn(n), there = turn(n + 1), secret = Buffer.from(`secret ${n}`);
    const entry = await file('ada', `right ${n}.txt`, secret, { fields, at: there });
    check(`${n}: before, Ben sees nothing`, (await read(entry.id, there, 'ben')).status === 404);
    const grant = await share(entry.id, ['read'], here);
    const seen = await read(entry.id, there, 'ben');
    check(`${n}: shared, Ben reads it`, seen.status === 200 && seen.bytes.equals(secret), [describe(grant), describe(seen)]);
    check(`${n}: it is taken back`, (await call('DELETE', `/entries/${entry.id}/permissions/${grant.json?.id}`, { as: 'ada', at: there })).status < 300);
    const after = await read(entry.id, here, 'ben');
    check(`${n}: and he does not read it any more`, after.status === 404, describe(after));

    const path = `/public/${encodeURIComponent('c:ada')}/Copies/${encodeURIComponent(entry.name)}`;
    await call('PUT', `/entries/${entry.id}/link-access`, { as: 'ada', at: here, json: { enabled: true } });
    const open = await call('GET', path, { at: there });
    check(`${n}: with a link everybody reads it`, open.status === 200, describe(open));
    await call('PUT', `/entries/${entry.id}/link-access`, { as: 'ada', at: there, json: { enabled: false } });
    const shut = await call('GET', path, { at: here });
    check(`${n}: without it nobody`, shut.status === 404, describe(shut));
  }
  // What a person may do, not only see.
  const shared = await folder('ada', 'Shared', { parent_id: top.id, at: 'api1' });
  const put = (name, at) => upload('ben', name, Buffer.from('from Ben'), { fields: { parent_id: shared.id }, at });
  await share(shared.id, ['read'], 'api1');
  const early = await put('early.txt', 'api2');
  check('who may only read cannot add a file', [403, 404].includes(early.status), describe(early));
  await share(shared.id, ['read', 'write'], 'api2');
  const added = await put('added.txt', 'api1');
  check('allowed at one copy, it works at the other', added.status === 201, describe(added));
  const grants = (await call('GET', `/entries/${shared.id}/permissions`, { as: 'ada', at: 'api1' })).json.items.filter((g) => g.principal.id === people.ben);
  for (const grant of grants) await call('DELETE', `/entries/${shared.id}/permissions/${grant.id}`, { as: 'ada', at: 'api1' });
  const late = await put('late.txt', 'api2');
  check('taken back at one, it is refused at the other', grants.length > 0 && [403, 404].includes(late.status), describe(late));
});

await part('a sign-in counts at both copies, and so does its end', async () => {
  const me = (at) => call('GET', '/me', { as: 'eve', at });
  check('one sign-in works at both', (await Promise.all(both.map(me))).every((a) => a.status === 200));
  const gone = { uuid: people.eve, membership_id: `briefcase:${people.eve}`, reason: 'stk_rotated' }, id = randomUUID();
  check('the message about its end comes to one copy', (await webhook('membership.signed_out', gone, { at: 'api1', id })).status === 204);
  check('the other refuses it at once', (await me('api2')).status === 401);
  await sleep(1100); signInAgain('eve');
  check('a new one works at both', (await Promise.all(both.map(me))).every((a) => a.status === 200));
  check('the same message at the other copy ends nothing twice', (await webhook('membership.signed_out', gone, { at: 'api2', id })).status === 204 && (await me('api1')).status === 200);
});

// ------------------------------------------------------------------ uploads that go to both

await part('an upload whose parts are handled by different copies', async () => {
  const bytes = randomBytes(37 * MB + 5), key = randomUUID(), used = await usage();
  const numbers = (answer) => answer.json.parts.map((p) => p.part_number).join();
  const first = await direct('ada', 'parts.bin', bytes, { key, fields, only: [1, 4], at: 'api1' });
  check('one copy opens it, all five parts are wanted', first.status === 202 && numbers(first) === '1,2,3,4,5', describe(first));
  const second = await direct('ada', 'parts.bin', bytes, { key, fields, only: [2], at: 'api2' });
  check('the other wants only what is missing', second.status === 202 && numbers(second) === '2,3,5', describe(second));
  check('nobody sees half a file', (await named('parts.bin')).length === 0 && await usage('api2') === used);
  const done = await direct('ada', 'parts.bin', bytes, { key, fields, at: turn });
  check('and it is finished', done.status === 201 && done.json.size === bytes.length, describe(done));
  for (const at of both) check(`${at} gives it back whole`, sha((await read(done.json.id, at)).bytes) === sha(bytes));
  const again = await direct('ada', 'parts.bin', bytes, { key, fields, at: 'api1' });
  check('sent once more it is the same file', again.json?.id === done.json.id && (await history(done.json.id, 'api2')).length === 1, describe(again));
  check('and counted once', await usage() === used + bytes.length);
});

await part('an upload of another app, and one with a ticket', async () => {
  const app = await proof('ada', ['briefcase.uploads.reserve', 'briefcase.uploads.commit', 'briefcase.uploads.status']);
  for (const size of [70_000, 17 * MB]) {
    const bytes = randomBytes(size), operation_id = randomUUID();
    const wish = { operation_id, parent_path: '', name: `app ${size}.bin`, content_type: 'application/octet-stream', size, sha256: sha(bytes) };
    const reserved = await call('POST', '/obo/uploads/reserve', { proof: app, at: 'api1', json: wish });
    check(`${size}: reserved at one copy`, reserved.status === 200, describe(reserved));
    const { upload_id, capability } = reserved.json, headers = { 'x-briefcase-upload-capability': capability };
    if (size < 8 * MB) {
      const sent = await call('PUT', `/obo/uploads/${upload_id}/content`, { at: 'api2', body: bytes, headers: { ...headers, 'content-type': 'application/octet-stream' } });
      check(`${size}: sent to the other`, sent.status === 200, describe(sent));
    } else {
      const parts = [0, 1, 2].map((n) => bytes.subarray(n * 8 * MB, (n + 1) * 8 * MB)), json = { part_sha256: parts.map(sha) };
      let answer;
      for (let round = 0; round < 4; round += 1) {
        answer = await call('POST', `/obo/uploads/${upload_id}/parts`, { at: turn(round + 1), json, headers });
        if (answer.status !== 202) break;
        for (const link of answer.json.parts.slice(0, 2)) await fetch(link.url, { method: 'PUT', headers: link.headers, body: parts[link.part_number - 1] });
      }
      check(`${size}: its parts by turns`, answer.status === 200, describe(answer));
    }
    const done = await call('POST', '/obo/uploads/commit', { proof: app, at: 'api1', json: { operation_id, upload_id } });
    check(`${size}: finished at the first`, done.status === 200, describe(done));
    const state = await call('POST', '/obo/uploads/status', { proof: app, at: 'api2', json: { operation_id } });
    check(`${size}: the other says so too`, state.json?.published_entry_id === done.json?.published_entry_id, describe(state));
    check(`${size}: and has it whole`, sha((await read(done.json.published_entry_id, 'api2')).bytes) === sha(bytes));
  }
  const ticket = await call('POST', '/uploads/tickets', { as: 'ada', at: 'api1' });
  const sent = await upload(undefined, 'ticket.txt', Buffer.from('with a ticket'), { fields, at: 'api2', headers: { 'x-briefcase-upload-ticket': ticket.json?.ticket } });
  check('a ticket of one copy opens the other', sent.status === 201, describe(sent));
});

await part('the same upload at both at the same moment is one file', async () => {
  for (const [what, size, way] of [['small', 200_000], ['large', 20 * MB + 7], ['in parts', 17 * MB, 'parts']]) {
    const bytes = randomBytes(size), name = `same moment, ${what}.bin`, key = randomUUID(), used = await usage();
    const send = (at) => (way ? direct('ada', name, bytes, { key, fields, at }) : upload('ada', name, bytes, { key, fields, at }));
    if (way) await direct('ada', name, bytes, { key, fields, only: [1, 2, 3] });
    const answers = await Promise.all(both.map(send));
    const saved = answers.filter((a) => a.status === 201);
    check(`${what}: one of them saves it, the other says the same or that it is under way`, saved.length > 0 && answers.every((a) => [201, 409].includes(a.status)), answers.map(describe));
    const again = await Promise.all(both.map(send));
    check(`${what}: afterwards both know it`, again.every((a) => a.status === 201 && a.json.id === saved[0]?.json.id), again.map(describe));
    check(`${what}: it is one file with one version, counted once`, (await named(name)).length === 1 && (await history(again[0].json.id)).length === 1 && await usage() === used + size);
  }
});

// ------------------------------------------------------------------ changes at the same moment

await part('the same file changed at both at the same moment', async () => {
  const entry = await file('ada', 'changed.txt', Buffer.from('version 1'), { fields });
  const used = await usage(), texts = Array.from({ length: 16 }, (_, n) => Buffer.from(`changed by ${turn(n)}, number ${n}`));
  const answers = await many(16, (n) => upload('ada', 'changed.txt', texts[n], { fields, at: turn(n) }));
  check('every change is taken', answers.every((a) => a.status === 201 && a.json.id === entry.id), answers.filter((a) => a.status !== 201).map(describe));
  const rows = await sql(`SELECT version_number, content_sha256, version_id FROM briefcase.entry_versions WHERE entry_id = '${entry.id}' ORDER BY version_number`);
  check('none is lost: 17 versions, numbered without a gap', rows.map((r) => r.version_number).join() === Array.from({ length: 17 }, (_, n) => n + 1).join(), rows.map((r) => r.version_number));
  check('each with its own content', JSON.stringify(rows.slice(1).map((r) => r.content_sha256).sort()) === JSON.stringify(texts.map(sha).sort()));
  const seen = await Promise.all(both.map((at) => read(entry.id, at)));
  check('both show the last one', seen.every((a) => sha(a.bytes) === rows.at(-1).content_sha256), seen.map((a) => a.bytes.toString()));
  check('the storage used is right', await usage('api2') === used + texts.reduce((sum, t) => sum + t.length, 0));

  for (let n = 0; n < 6; n += 1) {
    const name = `new at both ${n}.txt`;
    const made = await Promise.all(both.map((at) => upload('ada', name, Buffer.from(`new from ${at}`), { fields, at })));
    const good = made.filter((a) => a.status === 201), entries = await named(name);
    check(`${name}: one file, and nothing lost that was accepted`, good.length > 0 && made.every((a) => [201, 409].includes(a.status)) && entries.length === 1 && (await history(entries[0].entry_id)).length === good.length, made.map(describe));

    const [x, y] = await Promise.all(both.map((at) => file('ada', `${at} ${n}.txt`, Buffer.from(at), { fields, at })));
    const renamed = await Promise.all([x, y].map((e, i) => call('PATCH', `/entries/${e.id}`, { as: 'ada', at: both[i], json: { name: `wanted by both ${n}.txt` } })));
    check(`${n}: two files that want one name: one gets it`, renamed.map((a) => a.status).sort().join() === '200,409', renamed.map(describe));

    const [a, b] = await Promise.all(both.map((at) => folder('ada', `folder of ${at} ${n}`, { parent_id: top.id, at })));
    const moved = await Promise.all([call('PATCH', `/entries/${a.id}`, { as: 'ada', at: 'api1', json: { parent_id: b.id } }), call('PATCH', `/entries/${b.id}`, { as: 'ada', at: 'api2', json: { parent_id: a.id } })]);
    const above = await sql(`SELECT entry_id FROM briefcase.entries WHERE entry_id IN (${list([a.id, b.id])}) AND parent_id = '${top.id}'`);
    check(`${n}: two folders moved into each other: only one is`, moved.filter((m) => m.status === 200).length === 1 && moved.every((m) => m.status < 500) && above.length === 1, moved.map(describe));

    const doomed = await file('ada', `doomed ${n}.txt`, Buffer.from('doomed'), { fields });
    const clash = await Promise.all([call('DELETE', `/entries/${doomed.id}`, { as: 'ada', at: 'api1' }), upload('ada', doomed.name, Buffer.from('still changed'), { fields, at: 'api2' })]);
    check(`${n}: deleted here and changed there: both get a clear answer`, clash.every((c) => c.status < 500), clash.map(describe));
  }
});

await part('no copy left anything in the bucket that nobody knows', async () => {
  const said = await checkFiles();
  // Tests before this one may have left something: files in a person's own bucket, which are not checked, and one stray object.
  check('every file is there and right', said['files in the database'] > 40 && said['files in the database, same size and SHA-256'] + said[THEIRS] === said['files in the database'] && said[THEIRS] === (checkedBefore[THEIRS] ?? 0), said.text);
  check('and nothing else', said[LEFT] === (checkedBefore[LEFT] ?? 0), [checkedBefore[LEFT], said.text]);
});

// ------------------------------------------------------------------ copies that stop and die

/** Eight people at work while `work` happens. Like a load balancer: only copies whose /readyz was well at the last look, twice a second. */
async function traffic(work) {
  let on = true;
  const open = new Set(both), done = { api1: 0, api2: 0 }, bad = [], saved = [];
  const look = (async () => {
    while (on) {
      await Promise.all(both.map(async (name) => {
        const well = await fetch(`http://127.0.0.1:${PORTS[name]}/readyz`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
        if (well) open.add(name); else open.delete(name);
      }));
      await sleep(500);
    }
  })();
  const crowd = many(8, async (who) => {
    for (let n = who; on; n += 1) {
      const at = [...open].sort()[n % (open.size || 1)], name = `traffic ${who} ${n}.txt`;
      try {
        const answer = n % 3 ? await call('GET', `/entries/${top.id}`, { as: 'ada', at }) : await upload('ada', name, Buffer.from(name), { fields, at });
        if (answer.status >= 300) bad.push(`${at} ${describe(answer)}`); else { done[at] += 1; if (n % 3 === 0) saved.push(answer.json.id); }
      } catch (error) { bad.push(`${at} ${error.message} ${error.cause?.code ?? ''}`); }
      await sleep(20);
    }
  });
  try { await work(); } finally { on = false; await Promise.all([look, crowd]); }
  return { done, bad, saved };
}

await part('an update of both copies, one after the other, goes unnoticed', async () => {
  const { done, bad, saved } = await traffic(async () => {
    await sleep(1500);
    for (const name of both) {
      await host('term', name);
      check(`${name} ends in time without an error`, (await host('wait', name)).startsWith('0 '));
      await start(name); await sleep(1500);
    }
  });
  console.log(`      ${done.api1} and ${done.api2} requests at the two copies`);
  check('no request failed', bad.length === 0, bad.slice(0, 5));
  check('both copies worked', done.api1 > 50 && done.api2 > 50 && saved.length > 50, done);
  check('every file that was accepted is there', await one(`SELECT count(*) FROM briefcase.entries WHERE entry_id IN (${list(saved)})`) === String(saved.length));
});

/** Half an upload to api1, then something happens to that copy, then the same upload goes to api2 under the same key. */
async function halfway(what, bytes, happens, { held = false } = {}) {
  const name = `${what}.bin`, key = randomUUID(), used = await usage('api2');
  const it = await beginUpload(top.id, name, bytes.length, { key, at: 'api1' });
  for (let at = 0; at < 3 * MB; at += MB) await it.send(bytes.subarray(at, at + MB));
  await happens(it);
  check(`${what}: the other copy goes on`, (await call('GET', '/me', { as: 'ada', at: 'api2' })).status === 200);
  check(`${what}: half a file is not seen`, (await named(name)).length === 0 && await usage('api2') === used);
  const again = () => upload('ada', name, bytes, { key, fields, at: 'api2' });
  let sent = await again();
  if (held && sent.status === 409) {
    // The dead copy could still be at work, so its key is held for up to five minutes. Here they pass at once.
    await sql("UPDATE briefcase.idempotency_records SET locked_until = clock_timestamp() - interval '1 second' WHERE locked_until > clock_timestamp()");
    sent = await again();
  }
  check(`${what}: the same again at the other copy works`, sent.status === 201, describe(sent));
  check(`${what}: whole, once, and counted once`, sha((await read(sent.json?.id, 'api2')).bytes) === sha(bytes) && (await history(sent.json.id, 'api2')).length === 1 && await usage('api2') === used + bytes.length);
  it.socket.destroy();
}

await part('a copy is stopped in the middle of an upload', async () => {
  for (const [size, bytes] of [['small', randomBytes(5 * MB)], ['large', randomBytes(21 * MB)]]) {
    await halfway(`stopped, ${size}`, bytes, async (it) => {
      await host('term', 'api1');
      for (let at = 3 * MB; at < bytes.length && !it.answer(); at += 64 << 10) { await it.send(bytes.subarray(at, at + (64 << 10))); await sleep(size === 'large' ? 150 : 1300); }
      await until('an answer', 25, () => it.answer().includes('\r\n\r\n'));
      check(`${size}: it hears that it must send it again`, /^HTTP\/1.1 503/.test(it.answer()) && it.answer().includes('upload_interrupted'), it.answer().slice(0, 300));
    });
    check('the copy ends without an error', (await host('wait', 'api1')).startsWith('0 '));
    await start('api1');
  }
});

await part('a copy is killed in the middle of an upload', async () => {
  await bothRun();
  for (const [size, bytes] of [['small', randomBytes(5 * MB)], ['large', randomBytes(21 * MB)]]) {
    await halfway(`killed, ${size}`, bytes, async (it) => {
      await sleep(500); await host('kill', 'api1'); await until('closed', 20, () => it.closed());
      check(`${size}: it is no success`, !/^HTTP\/1.1 2/.test(it.answer()), it.answer().slice(0, 200));
    }, { held: true });
    await start('api1');
  }
  // Sent straight to the bucket, nothing is lost with the copy: the other one goes on where it was.
  const bytes = randomBytes(20 * MB), key = randomUUID();
  await direct('ada', 'killed, in parts.bin', bytes, { key, fields, only: [1, 2], at: 'api1' });
  await host('kill', 'api1');
  const rest = await direct('ada', 'killed, in parts.bin', bytes, { key, fields, only: [3], at: 'api2' });
  check('the other copy wants only the missing part', rest.status === 202 && rest.json.parts.length === 1, describe(rest));
  const done = await direct('ada', 'killed, in parts.bin', bytes, { key, fields, at: 'api2' });
  check('and finishes the file at once', done.status === 201 && sha((await read(done.json.id, 'api2')).bytes) === sha(bytes), describe(done));
  await start('api1');
});

await part('both start again with nothing kept, and everything is still there', async () => {
  await bothRun();
  const look = async (at) => JSON.stringify(await Promise.all(['/me', '/drives', `/entries?parent_id=${top.id}&limit=100`, '/bin', '/usage', '/notifications'].map(async (path) => { const a = await call('GET', path, { as: 'ada', at }); return [path, a.status, a.json]; })));
  const before = await look('api1');
  check('both say the same', before === await look('api2'));
  for (const name of both) await host('remove', name);
  await Promise.all(both.map((name) => start(name)));
  for (const at of both) check(`${at} says the same as before`, before === await look(at));
});

// ------------------------------------------------------------------ two workers

// Each has its own key, so the stand-ins see which one sent something. Shorter waits, so that a dead worker's work is taken over soon.
const worker = (name) => start(name, `BRIEFCASE_POSTMARK_SERVER_TOKEN=${name}`, `BRIEFCASE_GEMINI_API_KEY=${name}`, 'SSL_CERT_FILE=/certificates/rds.pem', 'BRIEFCASE_WORKER_LEASE_SECONDS=5', 'BRIEFCASE_S3_OPERATION_TIMEOUT_SECONDS=10');
/** Shares so many files with Ben and gives the ids of the emails that must go out for it. */
async function invite(kind, count) {
  const made = await many(count, async (n) => {
    const entry = await file('ada', `${kind} ${n}.txt`, Buffer.from(kind), { fields, at: turn(n) }), grant = await share(entry.id, ['read'], turn(n + 1));
    if (grant.status >= 300) throw new Error(describe(grant));
    return entry.id;
  });
  const rows = await sql(`SELECT o.event_id FROM briefcase.outbox_events o JOIN briefcase.notifications n ON n.notification_id::text = o.aggregate_id
    WHERE o.topic = 'briefcase.invitation-email.v1' AND n.entry_id IN (${list(made)})`);
  check(`${kind}: an email for each of the ${count}`, rows.length === count, rows.length);
  return rows.map((r) => r.event_id);
}
const waiting = async (ids) => Number(await one(`SELECT count(*) FROM briefcase.outbox_events WHERE event_id IN (${list(ids)}) AND status <> 'delivered'`));
const sent = async (ids) => (await outside()).emails.filter((e) => ids.includes(e.id));
/** Waits until the first worker has emails on their way, just handed over and not answered yet. */
const underWay = (ids) => until('worker1 is sending', 60, async () => (await sent(ids)).some((e) => e.by === 'worker1' && !e.answered && Date.now() - e.at < 700));

await part('every email goes out once, whichever worker sends it', async () => {
  await bothRun();
  await call('GET', '/drives', { as: 'ben' }); // like the website, which never asks for /me
  check("Ben's address is known", await one(`SELECT email FROM briefcase.accounts WHERE account_uuid = '${people.ben}'`) === 'ben@people.example');
  await emailsTake(400);
  const ids = await invite('mail', 24);
  // Earlier versions wrote an event for every change of a file, and nobody took it. Those still wait in the table.
  await sql(`INSERT INTO briefcase.outbox_events (org_id, event_id, topic, aggregate_type, aggregate_id, payload, available_at)
    SELECT o.org_id, gen_random_uuid(), 'briefcase.domain-events.v1', 'entry', 'old-' || n, '{}', clock_timestamp() - interval '1 day'
    FROM (SELECT org_id FROM briefcase.organizations LIMIT 1) o, generate_series(1, 600) n`);
  const others = Number(await one("SELECT count(*) FROM briefcase.outbox_events WHERE status = 'pending' AND topic <> 'briefcase.invitation-email.v1'"));
  await Promise.all([worker('worker1'), worker('worker2')]);
  const started = Date.now();
  await until('all emails are sent', 90, async () => await waiting(ids) === 0);
  const seconds = (Date.now() - started) / 1000;
  console.log(`      24 emails took ${seconds.toFixed(1)} s, with ${others} other events before them`);
  check('they do not wait behind other events', others > 500 && seconds < 20, [others, seconds]);
  const went = await sent(ids);
  check('24 emails, each once', went.length === 24 && twice(went.map((e) => e.id)).length === 0, went.length);
  check('to him', went.every((e) => e.to === 'ben@people.example'));
  check('both workers sent some', new Set(went.map((e) => e.by)).size === 2, went.map((e) => e.by));
});

await part('a worker stops in the middle of sending', async () => {
  await emailsTake(2500);
  const ids = await invite('stopping', 16);
  await underWay(ids);
  await host('term', 'worker1');
  check('it ends in time without an error', (await host('wait', 'worker1')).startsWith('0 '));
  await until('the other sends the rest', 90, async () => await waiting(ids) === 0);
  const went = await sent(ids);
  check('16 emails, each once', went.length === 16 && twice(went.map((e) => e.id)).length === 0, went.length);
  await worker('worker1');
});

await part('a worker is killed in the middle of sending', async () => {
  const ids = await invite('killing', 16);
  await underWay(ids);
  await host('kill', 'worker1');
  await until('the other sends the rest', 120, async () => await waiting(ids) === 0);
  const went = await sent(ids), again = twice(went.map((e) => e.id));
  check('no email is lost', new Set(went.map((e) => e.id)).size === 16, went.length);
  // Postmark may have taken these before the worker died. Nobody can know, so they go out again rather than not at all.
  const open = went.filter((e) => e.by === 'worker1' && !e.answered).map((e) => e.id);
  check('twice at most those that were on their way at that moment', again.every((id) => open.includes(id)) && open.length <= 4, [again, open]);
  console.log(`      ${open.length} were on their way, ${again.length} went out twice`);
  await emailsTake(0); await worker('worker1');
});

await part('what costs money is done once', async () => {
  const entries = await many(20, (n) => file('ada', `paid ${n}.txt`, Buffer.from(`some words, number ${n}`), { fields, at: turn(n) }));
  await until('all are ready for the search', 240, async () => await one(`SELECT count(*) FROM briefcase.search_documents WHERE entry_id IN (${list(entries.map((e) => e.id))}) AND embedding_status = 'indexed'`) === '20');
  await sleep(5000);
  const paid = (await outside()).searches.filter((s) => /title: paid \d+\.txt/.test(s.text)).map((s) => s.text);
  check('20 files, 20 paid calls', paid.length === 20 && twice(paid).length === 0, paid.length);
});

/** Files with several versions each, and what of them is in the bucket. */
async function pile(kind, count, rounds, more = {}) {
  const made = await many(count, async (n) => {
    const entry = await file('ada', `${kind} ${n}.txt`, randomBytes(500), { fields: { ...fields, ...more }, at: turn(n) });
    for (let r = 1; r < rounds; r += 1) { const next = await upload('ada', `${kind} ${n}.txt`, randomBytes(500 + r), { fields, at: turn(n + r) }); if (next.status !== 201) throw new Error(describe(next)); }
    return entry.id;
  });
  const names = (await Promise.all(made.map((id) => objects(id)))).flat().map((o) => o.name);
  check(`${kind}: ${count * rounds} objects are in the bucket`, names.length === count * rounds && (await Promise.all(names.map((name) => versions(PRESENT, name)))).every((v) => v.length === 1));
  return { ids: made, names };
}
const gone = (ids) => async () => await one(`SELECT count(*) FROM briefcase.entries WHERE entry_id IN (${list(ids)})`) === '0';
const deletions = async (names) => (await calls()).filter((c) => c.op === 'DeleteObjectVersion' && names.includes(c.name) && c.status < 300).map((c) => `${c.name} ${c.query}`);
const nothingLeft = async (names) => (await Promise.all(names.map((name) => versions(PRESENT, name)))).every((v) => v.length === 0);

await part('what is deleted for good is deleted and written down once', async () => {
  const used = await usage(), bin = await pile('binned', 12, 3), timed = await pile('timed', 12, 1, { self_destruct_minutes: 60 });
  await many(12, (n) => call('DELETE', `/entries/${bin.ids[n]}`, { as: 'ada', at: turn(n) }));
  const ending = await many(12, async (n) => {
    const entry = await file('ada', `ending ${n}.txt`, Buffer.from('ends'), { fields });
    const invited = await call('POST', `/entries/${entry.id}/invitations`, { as: 'ada', at: turn(n), json: { principal: { type: 'carbon', id: people.ben }, access: ['read'], expires_in_minutes: 60 } });
    if (invited.status >= 300) throw new Error(describe(invited));
    return entry.id;
  });
  // For all of them the time is up at the same moment, and both workers look twice a second.
  await sql(`UPDATE briefcase.entries SET purge_after = clock_timestamp() WHERE entry_id IN (${list(bin.ids)});
    UPDATE briefcase.entries SET self_destruct_at = clock_timestamp() - interval '1 second' WHERE entry_id IN (${list(timed.ids)});
    UPDATE briefcase.permission_grants SET expires_at = clock_timestamp() - interval '1 second' WHERE entry_id IN (${list(ending)})`);
  await until('all are gone', 120, gone([...bin.ids, ...timed.ids]));
  const done = await deletions([...bin.names, ...timed.names]);
  check('48 objects, each deleted once', done.length === 48 && twice(done).length === 0, done.length);
  check('nothing of them is left', await nothingLeft([...bin.names, ...timed.names]));
  check('the storage used is right again', await usage() === used + 12 * 4, [await usage(), used]);
  await sleep(2000);
  const log = async (action, ids) => (await sql(`SELECT entry_id FROM briefcase.audit_events WHERE action = '${action}' AND entry_id IN (${list(ids)})`)).map((r) => r.entry_id);
  for (const [what, action, ids] of [['the end of a file', 'entry.self_destructed.v1', timed.ids], ['the end of a share', 'permission.expiring_share_expired.v1', ending]]) {
    const lines = await log(action, ids);
    check(`${what} is in the log once`, lines.length === 12 && twice(lines).length === 0, lines.length);
  }
});

await part('a worker is killed in the middle of deleting', async () => {
  // The first one has this work alone when it dies, because one worker at a time does it.
  await host('remove', 'worker2'); await sleep(2500);
  const used = await usage(), { ids, names } = await pile('dying', 20, 2);
  await failNext({ op: 'DeleteObjectVersion', when: 'slow', milliseconds: 800, times: 1000 });
  await many(20, (n) => call('DELETE', `/entries/${ids[n]}`, { as: 'ada', at: turn(n) }));
  await sql(`UPDATE briefcase.entries SET purge_after = clock_timestamp() WHERE entry_id IN (${list(ids)})`);
  await until('it is deleting', 60, async () => (await deletions(names)).length >= 6);
  await worker('worker2');
  await host('kill', 'worker1');
  const before = (await deletions(names)).length;
  check('it died before the end', before < 40, before);
  await until('the other finishes it', 150, gone(ids));
  await failNext({});
  check('nothing is left', await nothingLeft(names));
  check('and the storage used was given back once', await usage() === used, [await usage(), used]);
  check('nothing waits to be deleted', await until('the clean-up is done', 60, async () => await one('SELECT count(*) FROM briefcase.object_cleanup_jobs') === '0'));
});

await part('nothing failed inside', async () => {
  for (const name of [...both, 'worker2']) {
    const log = (await host('logs', name, '3000')).split('\n').filter((line) => /ERROR|panicked/.test(line));
    check(`${name} logged no error`, log.length === 0, log.slice(0, 5).join('\n'));
  }
});
end(190);
