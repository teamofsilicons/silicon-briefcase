// Uploads that break: whatever happens in the middle of one, no half file is ever seen, no storage is counted, nothing
// is left lying around, and sending the same again under the same key works. Then six large ones at once.
import { connect } from 'node:net';
import { Readable } from 'node:stream';
import { PORTS, PRESENT, WAITING, call, calls, check, describe, direct, end, failNext, folder, form, host, one, part, people, randomBytes, randomUUID, ready, s3, sha, sleep, sql, start, token, until, upload, versions } from './kit.mjs';

const MB = 1 << 20;
await start('api1'); await start('worker1');
const top = await folder('ada', 'Broken');
const fields = { parent_id: top.id };
const usage = async () => (await call('GET', '/usage', { as: 'ada' })).json.storage.used_bytes;
const names = async () => {
  const answer = await call('GET', `/entries?parent_id=${top.id}&limit=100`, { as: 'ada' });
  if (!answer.json?.items) throw new Error(`could not list upload entries: ${describe(answer)}`);
  return answer.json.items.map((e) => e.name);
};

/** The body of an upload as a browser writes it. */
function body(name, bytes) {
  const line = 'pods-test-line';
  const head = Buffer.from(`--${line}\r\ncontent-disposition: form-data; name="parent_id"\r\n\r\n${top.id}\r\n--${line}\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: application/octet-stream\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${line}--\r\n`);
  return { type: `multipart/form-data; boundary=${line}`, head, tail, size: head.length + bytes + tail.length };
}
/** Opens an upload by hand, so that the test decides what is sent and when it stops. `length` false: not announced. */
async function begin(name, bytes, { key, length = true, announce = 0 } = {}) {
  const wrap = body(name, bytes), socket = connect(PORTS.api1, '127.0.0.1');
  let answer = '', closed = false;
  socket.on('data', (data) => { answer += data; }); socket.on('close', () => { closed = true; }); socket.on('error', () => {});
  await new Promise((done, fail) => { socket.once('connect', done); socket.once('error', fail); });
  socket.write(`POST /api/v1/uploads HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${await token('ada')}\r\nidempotency-key: ${key}\r\ncontent-type: ${wrap.type}\r\n${length ? `content-length: ${wrap.size + announce}` : 'transfer-encoding: chunked'}\r\n\r\n`);
  const send = (data) => new Promise((done) => { if (closed || socket.destroyed) return done(); socket.write(length ? data : Buffer.concat([Buffer.from(`${data.length.toString(16)}\r\n`), data, Buffer.from('\r\n')]), () => done()); setTimeout(done, 20_000).unref(); });
  await send(wrap.head);
  return { socket, send, wrap, answer: () => answer, closed: () => closed };
}
const sessions = async () => [...(await (await s3('GET', PRESENT, '', 'uploads')).text()).matchAll(/<Key>(.*?)<\/Key>/g)].map((m) => m[1]);
// What waits in the bucket: uploads in parts that are open, whole bodies, and the rows that say so.
const open = async () => (await sessions()).filter((name) => name.startsWith(WAITING));
const bodies = async () => (await versions(PRESENT, WAITING)).filter(([, , marker]) => !marker);
const already = new Set(await sessions());        // direct uploads that an earlier test left open on purpose
const written = async () => Number(await one('SELECT count(*) FROM briefcase.staged_uploads'));

/** Nothing of a broken upload is seen, counted or left; then the same upload under the same key works, once. */
async function nothingAndAgain(what, name, bytes, key, used, { locked = false } = {}) {
  check(`${what}: nobody sees a file`, !(await names()).includes(name), await names());
  check(`${what}: no storage is counted`, await usage() === used, [await usage(), used]);
  let sent = await upload('ada', name, bytes, { key, fields });
  if (locked && sent.status === 409) {
    // Whoever was killed may still be at work, so its key is held for up to five minutes. Here they pass at once.
    await sql("UPDATE briefcase.idempotency_records SET locked_until = clock_timestamp() - interval '1 second' WHERE locked_until > clock_timestamp()");
    sent = await upload('ada', name, bytes, { key, fields });
  }
  check(`${what}: the same again works`, sent.status === 201, describe(sent));
  if (sent.status !== 201) return;
  const back = await call('GET', `/entries/${sent.json.id}/content`, { as: 'ada' });
  check(`${what}: and is whole`, sha(back.bytes) === sha(bytes), back.bytes.length);
  const twice = await upload('ada', name, bytes, { key, fields });
  check(`${what}: sent twice it is one file`, twice.json?.id === sent.json.id && (await call('GET', `/entries/${sent.json.id}/versions`, { as: 'ada' })).json.items.length === 1, describe(twice));
  check(`${what}: counted once`, await usage() === used + bytes.length, [await usage(), used, bytes.length]);
}
const small = randomBytes(5 * MB), large = randomBytes(21 * MB + 9);
const both = async (what, work, more) => { for (const [size, bytes] of [['small', small], ['large', large]]) { const name = `${what} ${size}.bin`, key = randomUUID(), used = await usage(); await work(name, bytes, key); await nothingAndAgain(`${what}, ${size}`, name, bytes, key, used, more); } };
const pieces = async (it, bytes, upTo) => { for (let at = 0; at < upTo; at += MB) await it.send(bytes.subarray(at, Math.min(at + MB, upTo))); };

await part('a large upload waits in the bucket and is taken away afterwards', async () => {
  const it = await begin('waits.bin', large.length, { key: randomUUID() });
  await pieces(it, large, 17 * MB);
  check('its parts are in our folder while it arrives', await until('an open upload', 20, async () => (await open()).length === 1), await sessions());
  check('and written down', await written() === 1);
  await it.send(large.subarray(17 * MB)); await it.send(it.wrap.tail);
  await until('an answer', 30, () => it.answer().includes('\r\n\r\n'));
  check('it is saved', /^HTTP\/1.1 201/.test(it.answer()), it.answer().slice(0, 300));
  it.socket.destroy();
  await until('nothing waits', 20, async () => await written() === 0 && (await bodies()).length === 0 && (await open()).length === 0).catch(() => undefined);
  check('nothing waits afterwards', await written() === 0 && (await bodies()).length === 0 && (await open()).length === 0, [await written(), await bodies(), await open()]);
  // And if the storage does not delete it at that moment, the worker does it later.
  for (const op of ['DeleteObject', 'DeleteObjectVersion']) await failNext({ op, name: WAITING, times: 1000 });
  const sent = await upload('ada', 'stays.bin', large, { fields });
  await until('the waiting body remains', 20, async () => (await bodies()).length === 1 && await written() === 1).catch(() => undefined);
  check('the file is saved all the same', sent.status === 201, describe(sent));
  check('its waiting body is still there', (await bodies()).length === 1 && await written() === 1, [await bodies(), await written()]);
  await failNext({});
});

await part('the sender disappears in the middle', async () => {
  await both('cut, size announced', async (name, bytes, key) => { const it = await begin(name, bytes.length, { key }); await pieces(it, bytes, bytes.length * 0.7 | 0); await sleep(300); it.socket.destroy(); await sleep(500); });
  await both('cut, size not announced', async (name, bytes, key) => { const it = await begin(name, bytes.length, { key, length: false }); await pieces(it, bytes, bytes.length * 0.7 | 0); await sleep(300); it.socket.destroy(); await sleep(500); });
  await both('the connection ends politely but too early', async (name, bytes, key) => { const it = await begin(name, bytes.length, { key }); await pieces(it, bytes, bytes.length); it.socket.end(); await until('closed', 20, () => it.closed()); check('it is no success', !/^HTTP\/1.1 2/.test(it.answer()), it.answer().slice(0, 300)); });
});

await part('what was sent is not what was announced', async () => {
  await both('the end of the form is missing', async (name, bytes, key) => { const it = await begin(name, bytes.length, { key, length: false }); await pieces(it, bytes, bytes.length); it.socket.write('0\r\n\r\n'); await until('an answer', 20, () => it.answer().includes('\r\n\r\n')); check('it is refused', /^HTTP\/1.1 400/.test(it.answer()), it.answer().slice(0, 300)); it.socket.destroy(); });
  await both('more was announced than came', async (name, bytes, key) => { const it = await begin(name, bytes.length, { key, announce: 1000 }); await pieces(it, bytes, bytes.length); await it.send(it.wrap.tail.subarray(0, 4)); it.socket.end(); await until('closed', 20, () => it.closed()); check('it is no success', !/^HTTP\/1.1 2/.test(it.answer()), it.answer().slice(0, 300)); });
  const key = randomUUID(), used = await usage();
  const first = await direct('ada', 'parts.bin', large, { key, fields, only: [1] });
  const wrong = await fetch(first.json.parts[1].url, { method: 'PUT', headers: first.json.parts[1].headers, body: randomBytes(8 * MB) });
  check('a part with other bytes is refused by the storage', wrong.status === 400, wrong.status);
  check('nobody sees the file while parts are missing', !(await names()).includes('parts.bin') && await usage() === used);
  const done = await direct('ada', 'parts.bin', large, { key, fields });
  check('the missing parts finish it', done.status === 201 && sha((await call('GET', `/entries/${done.json.id}/content`, { as: 'ada' })).bytes) === sha(large), describe(done));
});

await part('the storage fails', async () => {
  const failing = [['at the first step', 'CreateMultipartUpload', 'before', [large]], ['at a part', 'UploadPart', 'before', [large]], ['at the last step', 'CompleteMultipartUpload', 'before', [large]],
    ['after the last step', 'CompleteMultipartUpload', 'after', [large]], ['while the file is saved', 'PutObject', 'before', [small]], ['after the file is saved', 'PutObject', 'after', [small]]];
  for (const [what, op, when, files] of failing) for (const bytes of files) {
    const name = `storage fails ${what}.bin`, key = randomUUID(), used = await usage();
    await failNext({ op, when, times: 1000 });
    const answer = await upload('ada', name, bytes, { key, fields });
    await failNext({});
    check(`${what}: a clear answer`, answer.status === 503 && typeof answer.code === 'string', describe(answer));
    await nothingAndAgain(what, name, bytes, key, used, { locked: true });
  }
  const key = randomUUID();
  await failNext({ op: 'PutObject', times: 1 });
  const answer = await upload('ada', 'only a moment.bin', small, { key, fields });
  check('one short failure is not noticed', answer.status === 201, describe(answer));
  await failNext({});
  // The same for a file that comes from the waiting room in the bucket. Whatever fails, no copy stays that nobody knows.
  const stored = async () => versions(PRESENT, (await calls()).filter((c) => c.op === 'PutObject' && c.name.endsWith('/versions/initial')).at(-1).name);
  check('and the file is in the bucket once', (await stored()).length === 1, await stored());
  await failNext({ op: 'PutObject', times: 1 });
  const again = await upload('ada', 'only a moment, large.bin', large, { fields });
  await failNext({});
  check('one short failure of a large file is not noticed', again.status === 201, describe(again));
  check('and the large file is in the bucket once', (await stored()).length === 1, await stored());
  for (const [size, bytes] of [['small', small], ['large', large]]) {
    await failNext({ op: 'PutObject', when: 'after', times: 1000 });
    const lost = await upload('ada', `answer lost ${size}.bin`, bytes, { fields });
    await failNext({});
    check(`the answer is lost, ${size}: it is no success`, lost.status === 503, describe(lost));
    check(`the answer is lost, ${size}: no copy stays in the bucket`, (await stored()).length === 0, await stored());
  }
});

await part('the database fails after the storage is done', async () => {
  await sql(`CREATE FUNCTION public.fail_now() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'only a test'; END $$;
    GRANT EXECUTE ON FUNCTION public.fail_now() TO PUBLIC`);
  for (const [size, bytes] of [['small', small], ['large', large]]) {
    const name = `database fails ${size}.bin`, key = randomUUID(), used = await usage();
    await sql('CREATE TRIGGER fail_now BEFORE INSERT ON briefcase.entry_versions FOR EACH ROW EXECUTE FUNCTION public.fail_now()');
    const answer = await upload('ada', name, bytes, { key, fields });
    await sql('DROP TRIGGER fail_now ON briefcase.entry_versions');
    check(`${size}: it is no success`, answer.status >= 500, describe(answer));
    await nothingAndAgain(`the database fails, ${size}`, name, bytes, key, used, { locked: true });
  }
  await sql('DROP FUNCTION public.fail_now()');
});

await part('an update in the middle of an upload', async () => {
  await both('updated', async (name, bytes, key) => {
    const it = await begin(name, bytes.length, { key });
    await pieces(it, bytes, 3 * MB);
    await host('term', 'api1');
    const started = Date.now();
    for (let at = 3 * MB; at < bytes.length && !it.answer(); at += 64 << 10) { await it.send(bytes.subarray(at, at + (64 << 10))); await sleep(bytes.length > 10 * MB ? 150 : 1300); }
    await until('an answer', 25, () => it.answer().includes('\r\n\r\n'));
    check('it says that it must be sent again', /^HTTP\/1.1 503/.test(it.answer()) && /retry-after: \d+/i.test(it.answer()) && it.answer().includes('upload_interrupted'), it.answer().slice(0, 500));
    check('while there was still time', Date.now() - started < 23_000, Date.now() - started);
    it.socket.destroy();
    check('the program ends in time without an error', (await host('wait', 'api1')).startsWith('0 '));
    await start('api1');
  });
  // What is nearly done is finished.
  const it = await begin('nearly done.bin', small.length, { key: randomUUID() });
  await pieces(it, small, 4 * MB); await host('term', 'api1'); await sleep(1000);
  for (let at = 4 * MB; at < small.length; at += MB) await it.send(small.subarray(at, at + MB));
  await it.send(it.wrap.tail);
  await until('an answer', 20, () => it.answer().includes('\r\n\r\n'));
  check('an upload that ends in time is saved', /^HTTP\/1.1 201/.test(it.answer()), it.answer().slice(0, 300));
  await host('wait', 'api1'); await start('api1');
  check('and seen afterwards', (await names()).includes('nearly done.bin'));
});

await part('the program is killed in the middle of an upload', async () => {
  await both('killed', async (name, bytes, key) => {
    const it = await begin(name, bytes.length, { key });
    await pieces(it, bytes, bytes.length * 0.8 | 0); await sleep(500);
    await host('kill', 'api1'); await until('closed', 20, () => it.closed());
    check('it is no success', !/^HTTP\/1.1 2/.test(it.answer()), it.answer().slice(0, 200));
    await start('api1');
  }, { locked: true });
});

await part('nothing is left lying around', async () => {
  // Whatever a copy left behind is deleted by the worker once nobody can still be using it. Here that time has passed.
  const before = [await written(), (await bodies()).length, (await open()).length];
  check('there is something to take away: rows, a whole body and an upload in parts', before.every((n) => n > 0), before);
  await sql("UPDATE briefcase.staged_uploads SET cleanup_after = clock_timestamp()");
  await until('no waiting body is left', 90, async () => await written() === 0).catch(() => undefined);
  check('no waiting body is written down', await written() === 0, await sql('SELECT * FROM briefcase.staged_uploads LIMIT 3'));
  check('none is in the bucket', (await versions(PRESENT, WAITING)).length === 0, (await versions(PRESENT, WAITING)).slice(0, 4));
  await sleep(1000);
  const others = (await sessions()).filter((name) => !already.has(name));
  check('no upload in parts is open in the bucket, of files neither', others.length === 0, others);
});

await part('six files of 300 MB at once', async () => {
  const size = 300 * MB, piece = randomBytes(MB), used = await usage();
  await host('watch', 'api1');
  const started = Date.now();
  const answers = await Promise.all(Array.from({ length: 6 }, async (_, i) => {
    const name = `six ${i}.bin`, wrap = body(name, size);
    const stream = Readable.toWeb(Readable.from((function* () { yield wrap.head; for (let n = 0; n < 300; n += 1) yield piece; yield wrap.tail; })(), { objectMode: false, highWaterMark: MB }));
    return call('POST', '/uploads', { as: 'ada', body: stream, duplex: 'half', headers: { 'content-type': wrap.type, 'content-length': String(wrap.size) } });
  }));
  const seconds = (Date.now() - started) / 1000;
  check('all are saved', answers.every((a) => a.status === 201 && a.json.size === size), answers.map(describe));
  // Downloads of the same size through the program, at the same time.
  const downloads = await Promise.all(answers.map(async (a) => {
    const answer = await fetch(`http://127.0.0.1:${PORTS.api1}/api/v1/entries/${a.json.id}/content`, { headers: { authorization: `Bearer ${await token('ada')}` } });
    let bytes = 0; for await (const chunk of answer.body) bytes += chunk.length; return bytes;
  }));
  check('and come back whole', downloads.every((bytes) => bytes === size), downloads);
  const highest = Number(await host('peak', 'api1'));
  console.log(`      the highest memory was ${highest} MiB of 512 MiB, /tmp included; the uploads took ${seconds.toFixed(0)} s`);
  check('memory stays under its limit', highest > 0 && highest < 480, highest);
  check('and the program was not ended for it', (await fetch(`http://127.0.0.1:${PORTS.api1}/healthz`)).ok);
  check('storage is counted', await usage() === used + 6 * size);
});

await part('more slow uploads than there is room for', async () => {
  const many = await Promise.all(Array.from({ length: 33 }, (_, i) => begin(`slow ${i}.bin`, 20 * MB, { key: randomUUID() })));
  await Promise.all(many.map((it) => it.send(randomBytes(1000))));
  await sleep(500);
  const started = Date.now();
  const late = await upload('ada', 'late.txt', Buffer.from('late'), { fields });
  const waited = Date.now() - started;
  check('the next one hears that it should try again', late.status === 503 && waited < 55_000, `${waited} ms ${describe(late)}`);
  check('others are still answered', (await call('GET', '/me', { as: 'ada' })).status === 200);
  for (const it of many) it.socket.destroy();
  await sleep(1000);
  check('and afterwards it works', (await upload('ada', 'late.txt', Buffer.from('late'), { fields })).status === 201);
});
void people; void form; void ready;
end(185);
