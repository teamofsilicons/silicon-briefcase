// The move to a bucket of our own in another region. The host of today saves files in the former bucket. All of them
// are copied into the present one under the same names. Then the pods run with BRIEFCASE_S3_FORMER_BUCKET: everything
// must work, no saved row may change, and the former bucket must not be asked for anything.
import { FOLDER, FORMER, PRESENT, PLAIN, call, calls, check, checkFiles, describe, direct, end, file, folder, form, host, objects, one, part, people, picture, proof, randomBytes, randomUUID, s3, sha, sleep, sql, start, until, upload, versions } from './kit.mjs';

const MB = 1 << 20;
const big = randomBytes(20 * MB), huge = randomBytes(8 * MB + 5);
const saved = {};       // what the old host saved: name -> { id, bytes, objects }
let top, rowsBefore, formerBefore, unfinished, delegated;
const app = await proof('ada', ['briefcase.uploads.reserve', 'briefcase.uploads.commit', 'briefcase.uploads.status', 'briefcase.uploads.cancel']);

// Rows that say where something is, by the version they belong to.
const places = async () => Object.fromEntries((await sql(`SELECT version_id, md5(to_jsonb(v)::text) AS sum FROM briefcase.entry_versions v WHERE bucket_name = '${FORMER}'`)).map((r) => [r.version_id, r.sum]));
const light = (name) => `${name}.light.ogg`;
const under = { get parent_id() { return top.id; } };
const again = async (name, bytes, more) => { const answer = await upload('ada', name, bytes, { fields: under, ...more }); if (answer.status !== 201) throw new Error(describe(answer)); };
const keep = async (name, entry, bytes) => { saved[name] = { id: entry.id, bytes, objects: await objects(entry.id), url: entry.permanent_url }; return entry; };
const read = (id, query = '', more = {}) => call('GET', `/entries/${id}/content${query}`, { as: 'ada', ...more });
const deleteCurrentVersion = async (bucket, name) => {
  const current = (await versions(bucket, name)).find(([, , marker]) => !marker);
  return current ? s3('DELETE', bucket, name, `versionId=${encodeURIComponent(current[1])}`) : s3('DELETE', bucket, name);
};

await part('the host of today saves files in the former bucket', async () => {
  // Before Accounts, files went into another folder. Some of them are still there.
  await start('host', 'BRIEFCASE_S3_KEY_PREFIX=organizations');
  top = await folder('ada', 'Moved', { at: 'host' });
  const at = { at: 'host', fields: under };
  await keep('older.txt', await file('ada', 'older.txt', Buffer.from('from before'), at), Buffer.from('from before'));
  await start('host');
  await keep('notes.txt', await file('ada', 'notes.txt', Buffer.from('first'), at), Buffer.from('second'));
  await again('notes.txt', Buffer.from('second'), { at: 'host' });
  saved['notes.txt'].objects = await objects(saved['notes.txt'].id);
  const past = await file('ada', 'restored.txt', Buffer.from('long ago'), at);
  await again('restored.txt', Buffer.from('lately'), { at: 'host' });
  const oldest = (await call('GET', `/entries/${past.id}/versions`, { as: 'ada', at: 'host' })).json.items.at(-1);
  check('an old version was restored before the move', (await call('POST', `/entries/${past.id}/versions/${oldest.id}/restore`, { as: 'ada', at: 'host' })).status === 200);
  await keep('restored.txt', past, Buffer.from('long ago'));
  await keep('picture.png', await file('ada', 'picture.png', picture(), { ...at, type: 'image/png' }), picture());
  await keep('song.mp3', await file('ada', 'song.mp3', randomBytes(90_000), { ...at, type: 'audio/mpeg' }));
  await keep('twin.txt', await file('ada', 'twin.txt', Buffer.from('twin'), at), Buffer.from('twin'));
  await keep('soon.txt', await file('ada', 'soon.txt', Buffer.from('soon'), { at: 'host', fields: { ...{ parent_id: top.id }, self_destruct_minutes: 60 } }), Buffer.from('soon'));
  await keep('relayed.bin', await file('ada', 'relayed.bin', huge, at), huge);
  const sent = await direct('ada', 'big.bin', big, { at: 'host', fields: under });
  check('a file in three parts is saved', sent.status === 201, describe(sent));
  await keep('big.bin', sent.json, big);
  // a light copy, as the render function makes it, and a picture of the first page
  const song = saved['song.mp3'];
  check('a light copy is there', (await s3('PUT', FORMER, light(song.objects[0].name), '', { 'content-type': 'audio/ogg' }, 'light copy')).ok);
  await sql(`INSERT INTO briefcase.entry_previews (org_id, entry_id, version_id, status, content_type, image_bytes, generated_at, audio_bytes)
    SELECT org_id, entry_id, version_id, 'ready', 'image/png', '\\x${picture(4, 4).toString('hex')}', now(), 10 FROM briefcase.entry_versions WHERE entry_id = '${song.id}'
    ON CONFLICT (org_id, entry_id) DO UPDATE SET status = 'ready', content_type = 'image/png', image_bytes = EXCLUDED.image_bytes, generated_at = now(), error_code = NULL, audio_bytes = 10`);
  // two uploads that are not finished when the host stops
  unfinished = { key: randomUUID(), bytes: randomBytes(9 * MB) };
  const begun = await direct('ada', 'unfinished.bin', unfinished.bytes, { at: 'host', key: unfinished.key, only: [1], fields: under });
  check('an upload is under way', begun.status === 202, describe(begun));
  unfinished.id = begun.json.upload_id;
  const bytes = randomBytes(9 * MB), operation = randomUUID();
  const reserved = await call('POST', '/obo/uploads/reserve', { proof: app, at: 'host', json: { operation_id: operation, parent_path: '', name: 'app.bin', content_type: 'application/octet-stream', size: bytes.length, sha256: sha(bytes) } });
  check('an app has reserved an upload', reserved.status === 200, describe(reserved));
  delegated = { bytes, operation, ...reserved.json, parts: [sha(bytes.subarray(0, 8 * MB)), sha(bytes.subarray(8 * MB))] };
  const opened = await call('POST', `/obo/uploads/${delegated.upload_id}/parts`, { at: 'host', json: { part_sha256: delegated.parts }, headers: { 'x-briefcase-upload-capability': delegated.capability } });
  check('and begun', opened.status === 202, describe(opened));
  check('everything is in the former bucket', Object.values(saved).every((f) => f.objects.every((o) => o.bucket_name === FORMER)) && saved['notes.txt'].objects.length === 2 && saved['restored.txt'].objects.length === 3);
  const folders = Object.entries(saved).map(([name, f]) => [name, f.objects.map((o) => o.name.split('/')[0])]);
  check('one is in the folder from before, the others in the present one', FOLDER !== 'organizations' && folders.every(([name, all]) => all.every((f) => f === (name === 'older.txt' ? 'organizations' : FOLDER))), folders);
  await host('term', 'host');
  check('the host stops', (await host('wait', 'host')).startsWith('0 '));
});

await part('all files are copied into the present bucket under the same names', async () => {
  const names = new Set((await versions(FORMER)).filter(([, , marker]) => !marker).map(([name]) => name));
  check('there is something to copy', names.size >= 10, names.size);
  for (const name of names) {
    const source = { 'x-amz-copy-source': `/${FORMER}/${name.split('/').map(encodeURIComponent).join('/')}` };
    const size = Number((await s3('HEAD', FORMER, name)).headers.get('content-length'));
    if (size <= 8 * MB) { check(`${name} is copied`, (await s3('PUT', PRESENT, name, '', source)).ok); continue; }
    // a large one in parts of another size, as copy tools do it, so its ETag is another one
    const id = /<UploadId>(.*?)</.exec(await (await s3('POST', PRESENT, name, 'uploads', { 'content-type': 'application/octet-stream' })).text())[1];
    let list = '';
    for (let number = 1, at = 0; at < size; number += 1, at += 5 * MB) {
      const copied = await (await s3('PUT', PRESENT, name, `partNumber=${number}&uploadId=${encodeURIComponent(id)}`, { ...source, 'x-amz-copy-source-range': `bytes=${at}-${Math.min(at + 5 * MB, size) - 1}` })).text();
      list += `<Part><PartNumber>${number}</PartNumber><ETag>${/<ETag>(.*?)</.exec(copied)[1]}</ETag></Part>`;
    }
    const done = await s3('POST', PRESENT, name, `uploadId=${encodeURIComponent(id)}`, {}, `<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${list}</CompleteMultipartUpload>`);
    check(`${name} is copied in parts`, done.ok, await done.text());
  }
  const tag = async (bucket, name) => (await s3('HEAD', bucket, name)).headers.get('etag');
  const name = saved['big.bin'].objects[0].name;
  check('the ETag of the large one is another one now', await tag(FORMER, name) !== await tag(PRESENT, name));
  // The old sessions exist nowhere any more. Here the old bucket stays reachable, but the pods have no right to it.
  rowsBefore = await places(); formerBefore = JSON.stringify(await versions(FORMER));
  check('rows name the former bucket and region', await one(`SELECT count(*) FROM briefcase.entry_versions WHERE bucket_name = '${FORMER}' AND storage_region = 'us-east-1'`) === String(Object.keys(rowsBefore).length) && Object.keys(rowsBefore).length >= 8);
});

await part('the check of all files sees what is right and what is not', async () => {
  const wrong = ['missing', 'different size', 'different content', 'content not provable', 'not readable', 'in a bucket we do not know', "in an account's own bucket, not checked"].map((w) => `files in the database, ${w}`)
    .concat(['light copies of sound files, missing', 'light copies of sound files, different size', "objects in the bucket, left over in Briefcase's folder", 'objects in the bucket, left over outside it']);
  const problems = (said) => Object.fromEntries(wrong.filter((w) => said[w] !== 0).map((w) => [w, said[w]]));
  const files = Number(await one('SELECT count(*) FROM briefcase.entry_versions'));
  const said = await checkFiles();
  console.log(said.text.replace(/^/gm, '      '));
  check('after the copy everything is right', said.code === 0 && files >= 12 && said['files in the database, same size and SHA-256'] === files && said['files in the database'] === files, said.text);
  check('it counts nothing wrong', Object.keys(problems(said)).length === 0, problems(said));
  check('it knows the light copy', said['light copies of sound files'] === 1);
  // One thing is broken at a time, and exactly that is counted.
  const broken = async (what, expected, name, change) => {
    const before = Buffer.from(await (await s3('GET', PRESENT, name)).arrayBuffer());
    await change(before);
    const seen = await checkFiles(), found = problems(seen);
    // An object without a file is counted and said, but the files are still right.
    if (expected.includes('left over')) check(`${what}: it says so`, seen.code === 0 && seen.text.includes('does not name') && seen['objects in the bucket, bytes of all that is left over'] === 8, seen.text);
    else check(`${what}: it is not right`, seen.code === 1 && seen.text.includes('NOT right'), seen.text);
    check(`${what}: exactly one is counted`, JSON.stringify(found) === JSON.stringify({ [expected]: 1 }), found);
    if (expected.includes('left over')) await deleteCurrentVersion(PRESENT, name); else check('it is put back', (await s3('PUT', PRESENT, name, '', {}, before)).ok);
  };
  const other = (bytes) => { const changed = Buffer.from(bytes); changed[changed.length >> 1] ^= 1; return changed; };
  for (const name of ['picture.png', 'big.bin', 'restored.txt', 'older.txt']) {
    const key = saved[name].objects.at(-1).name;
    await broken(`${name} is deleted`, 'files in the database, missing', key, () => deleteCurrentVersion(PRESENT, key));
    await broken(`${name} has other bytes`, 'files in the database, different content', key, (bytes) => s3('PUT', PRESENT, key, '', {}, other(bytes)));
  }
  const song = light(saved['song.mp3'].objects[0].name);
  await broken('a light copy is deleted', 'light copies of sound files, missing', song, () => deleteCurrentVersion(PRESENT, song));
  const unknown = saved['twin.txt'].objects[0].name.replace(/.{4}$/, 'zzzz');
  await broken('an object nobody knows', "objects in the bucket, left over in Briefcase's folder", unknown, () => s3('PUT', PRESENT, unknown, '', {}, 'who am I'));
  await broken('one outside our folder', 'objects in the bucket, left over outside it', 'elsewhere/file', () => s3('PUT', PRESENT, 'elsewhere/file', '', {}, 'who am I'));
  check('put back it is right again', (await checkFiles()).code === 0);
  // From here on there is a neighbour whose name begins like another's: nobody may touch it, whatever happens to the other.
  check('a neighbour is there', (await s3('PUT', PRESENT, `${saved['twin.txt'].objects[0].name}-too`, '', {}, 'neighbour')).ok);
});

await part('the pods read every file', async () => {
  await start('api1');
  for (const [name, { id, bytes, url }] of Object.entries(saved)) {
    const whole = await read(id);
    check(`${name} is read`, whole.status === 200 && (!bytes || whole.bytes.equals(bytes)), `${whole.status} ${whole.bytes.length} ${whole.code ?? ''}`);
    const link = await read(id, '?direct=true');
    const straight = link.status === 307 ? await fetch(link.headers.get('location')) : undefined;
    check(`${name} is read, straight from the bucket when it is large`, straight ? straight.ok && Buffer.from(await straight.arrayBuffer()).equals(whole.bytes) : link.status === 200 && link.bytes.equals(whole.bytes), link.status);
    if (name === 'big.bin') check('a large one comes straight from the bucket', Boolean(straight), link.status);
    const old = await call('GET', `/paths/c:ada/Moved/${encodeURIComponent(name)}?disposition=inline`, { as: 'ada' });
    check(`${name} answers at its saved address`, [200, 307].includes(old.status), `${url} ${describe(old).slice(0, 200)}`);
  }
  for (const [from, to] of [[0, 9], [8 * MB - 5, 8 * MB + 5], [20 * MB - 7, 20 * MB - 1]]) {
    const some = await read(saved['big.bin'].id, '', { headers: { range: `bytes=${from}-${to}` } });
    check(`bytes ${from} to ${to}`, some.status === 206 && some.bytes.equals(big.subarray(from, to + 1)), some.status);
  }
  const small = await read(saved['song.mp3'].id, '?light=true');
  check('the light copy of a song', small.status === 200 && small.bytes.toString() === 'light copy', describe(small).slice(0, 200));
  const image = await call('GET', `/entries/${saved['song.mp3'].id}/preview`, { as: 'ada' });
  check('its picture', image.status === 200 && image.bytes.equals(picture(4, 4)), image.status);
  check('nobody else reads them', (await call('GET', `/entries/${saved['big.bin'].id}/content`, { as: 'ben' })).status === 404);
});

await part('old versions are listed and restored', async () => {
  const { id } = saved['notes.txt'];
  const list = await call('GET', `/entries/${id}/versions`, { as: 'ada' });
  check('two versions', list.json?.items.length === 2, describe(list));
  const back = await call('POST', `/entries/${id}/versions/${list.json.items.at(-1).id}/restore`, { as: 'ada' });
  check('the first one is restored', back.status === 200, describe(back));
  check('and read', (await read(id)).bytes.toString() === 'first');
  // one in the folder from before: its new version goes into the present folder, the first one is still read
  const { id: before } = saved['older.txt'];
  await again('older.txt', Buffer.from('newer'));
  const first = (await call('GET', `/entries/${before}/versions`, { as: 'ada' })).json.items.at(-1);
  const revived = await call('POST', `/entries/${before}/versions/${first.id}/restore`, { as: 'ada' });
  check('one from the folder from before is restored', revived.status === 200 && (await read(before)).bytes.toString() === 'from before', describe(revived));
  check('new versions go into the present folder', JSON.stringify((await objects(before)).map((o) => o.name.split('/')[0])) === JSON.stringify([FOLDER, FOLDER, 'organizations']), await objects(before));
  // a large one, whose copy was made in parts of another size
  const { id: large } = saved['big.bin'];
  await direct('ada', 'big.bin', huge, { fields: under });
  check('a new version of a large file', (await read(large)).bytes.equals(huge));
  const older = (await call('GET', `/entries/${large}/versions`, { as: 'ada' })).json.items.at(-1);
  const restored = await call('POST', `/entries/${large}/versions/${older.id}/restore`, { as: 'ada' });
  check('its first version is restored', restored.status === 200, describe(restored));
  check('and read', (await read(large)).bytes.equals(big));
  const now = [...await objects(id), ...await objects(large)].filter((o) => !rowsBefore[o.version_id]);
  check('new versions are saved in the present bucket', now.length === 3 && now.every((o) => o.bucket_name === PRESENT), now);
});

await part('an upload that was open at the stop says: start again', async () => {
  for (const time of ['first', 'second']) {
    const answer = await direct('ada', 'unfinished.bin', unfinished.bytes, { key: unfinished.key, fields: under });
    check(`the ${time} time`, answer.status === 409 && answer.code === 'multipart_expired' && /again/i.test(answer.json.error.message), describe(answer));
  }
  const fresh = await direct('ada', 'unfinished.bin', unfinished.bytes, { fields: under });
  check('started again it works', fresh.status === 201 && (await read(fresh.json.id)).bytes.equals(unfinished.bytes), describe(fresh));
  for (const time of ['first', 'second']) {
    const answer = await call('POST', `/obo/uploads/${delegated.upload_id}/parts`, { json: { part_sha256: delegated.parts }, headers: { 'x-briefcase-upload-capability': delegated.capability } });
    check(`an app hears it the ${time} time`, [404, 409].includes(answer.status) && (time === 'second' || answer.code === 'delegated_upload_expired'), describe(answer));
    const commit = await call('POST', '/obo/uploads/commit', { proof: app, json: { operation_id: delegated.operation, upload_id: delegated.upload_id } });
    check(`and cannot commit it the ${time} time`, commit.status === 409, describe(commit));
  }
  const status = await call('POST', '/obo/uploads/status', { proof: app, json: { operation_id: delegated.operation } });
  check('its state is final', status.status === 200 && !['reserved', 'receiving', 'staged', 'committed'].includes(status.json.state), describe(status));
});

await sql(`UPDATE briefcase.multipart_uploads SET expires_at = clock_timestamp() WHERE upload_id = '${unfinished.id}'`);
await sql(`UPDATE briefcase.delegated_uploads SET expires_at = clock_timestamp(), cleanup_after = clock_timestamp() WHERE upload_id = '${delegated.upload_id}'`);

/** Puts a file in the bin and lets the worker delete it for good now, not after its days in the bin. */
async function gone(id, bin = true) {
  if (bin) check('in the bin', (await call('DELETE', `/entries/${id}`, { as: 'ada' })).status === 204);
  await sql(bin ? `UPDATE briefcase.entries SET purge_after = clock_timestamp() WHERE entry_id = '${id}'`
    : `UPDATE briefcase.entries SET self_destruct_at = clock_timestamp() - interval '1 second' WHERE entry_id = '${id}'`);
  await until('the file is gone for good', 90, async () => await one(`SELECT count(*) FROM briefcase.entries WHERE entry_id = '${id}'`) === '0');
}
const left = async (bucket, name) => (await versions(bucket, name)).filter(([held]) => held === name).length;

await part('deleted for good means every version is gone, and only of that name', async () => {
  await start('worker1');
  const fresh = await file('ada', 'fresh.txt', Buffer.from('fresh'), { fields: under });
  await again('fresh.txt', Buffer.from('fresher'));
  saved['fresh.txt'] = { id: fresh.id, objects: await objects(fresh.id) };
  // The same name written twice, and a marker on top: what a bucket with versions really holds after some time.
  const twin = saved['twin.txt'].objects[0].name;
  await s3('PUT', PRESENT, twin, '', {}, 'twin once more');
  check('the bucket keeps versions', await left(PRESENT, twin) >= 2, await versions(PRESENT, twin));
  for (const name of ['twin.txt', 'fresh.txt', 'song.mp3', 'big.bin', 'soon.txt', 'relayed.bin', 'older.txt']) {
    const names = (await objects(saved[name].id)).map((o) => o.name);
    check(`${name} is there before`, names.length > 0 && (await Promise.all(names.map((n) => left(PRESENT, n)))).every((n) => n > 0));
    await gone(saved[name].id, name !== 'soon.txt');
    for (const held of [...names, ...names.map(light)]) check(`${name}: nothing is left of ${held.split('/').pop()}`, await left(PRESENT, held) === 0, await versions(PRESENT, held));
  }
  check('the neighbour is still there', await (await s3('GET', PRESENT, `${twin}-too`)).text() === 'neighbour');
  await until('nothing waits to be deleted', 60, async () => await one("SELECT count(*) FROM briefcase.object_cleanup_jobs") === '0');
  check('the clean-up came to its end', true);
  await until('the open uploads are settled', 60, async () => await one(`SELECT count(*) FROM briefcase.multipart_uploads WHERE upload_id = '${unfinished.id}' AND status NOT IN ('aborted', 'expired', 'completed')`) === '0'
    && await one(`SELECT count(*) FROM briefcase.delegated_uploads WHERE upload_id = '${delegated.upload_id}' AND status IN ('reserved', 'receiving', 'staged', 'cleanup_pending')`) === '0');
  check('open uploads came to their end', true);
});

await part('nothing happened to the rows and to the former bucket', async () => {
  const now = await places();
  check('rows that are left did not change', Object.keys(now).length > 0 && Object.entries(now).every(([id, sum]) => rowsBefore[id] === sum));
  check('the former bucket is as it was', JSON.stringify(await versions(FORMER)) === formerBefore);
  const asked = (await calls()).filter((c) => c.key === 'pods');
  check('it was not asked for anything', asked.length > 50 && asked.every((c) => c.bucket !== FORMER), asked.filter((c) => c.bucket === FORMER).slice(0, 5));
  check('every call named the region of the present bucket', asked.every((c) => c.region === 'ap-south-1'), asked.find((c) => c.region !== 'ap-south-1'));
  const lists = asked.filter((c) => c.op === 'ListObjectVersions').map((c) => new URLSearchParams(c.query).get('prefix'));
  const invalid = lists.filter((prefix) => !prefix || !/\/(?:object(?:\.light\.ogg)?|(?:initial|[0-9a-f-]{36})(?:\.light\.ogg)?)$/.test(prefix));
  check('versions are listed by one full name only', lists.length > 0 && invalid.length === 0, invalid);
});

await part('a bucket that keeps no versions works the same', async () => {
  for (const name of ['api1', 'worker1']) await start(name, `BRIEFCASE_S3_BUCKET=${PLAIN}`, 'BRIEFCASE_S3_FORMER_BUCKET=');
  const entry = await file('ada', 'plain.txt', Buffer.from('plain'), { fields: under });
  const [{ name }] = await objects(entry.id);
  check('it is there', (await s3('HEAD', PLAIN, name)).ok && (await read(entry.id)).bytes.toString() === 'plain');
  await gone(entry.id);
  check('it is gone', (await s3('HEAD', PLAIN, name)).status === 404);
});
await sleep(0); void people; void form;
end(160);
