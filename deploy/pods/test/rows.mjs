// The row rules of the database, with the user the API really has: one account does not see, change or list another's
// rows, and the same question gives the owner its own. A superuser would see both, which is what makes this a test.
import { PRESENT, call, check, end, file, folder, objects, one, part, people, randomUUID, s3, sql, start, until, upload, versions, webhook } from './kit.mjs';

const user = 'briefcase_accounts_api';
const as = (who) => `SELECT set_config('briefcase.org_id', '${people[who]}', true), set_config('briefcase.actor_type', 'carbon', true), set_config('briefcase.actor_id', '${people[who]}', true),
  set_config('briefcase.origin_app_id', '', true), set_config('briefcase.testing_environment_id', '', true), set_config('briefcase.request_id', 'rows', true);`;
const attempt = (text, more) => sql(text, more).then((rows) => rows.did, (error) => error.message);
let tables;

await part('two accounts with files, shares and history', async () => {
  await start('api1');
  for (const who of ['ben', 'eve']) {
    const top = await folder(who, 'Rows');
    const entry = await file(who, 'rows.txt', Buffer.from(`of ${who}`), { fields: { parent_id: top.id } });
    await upload(who, 'rows.txt', Buffer.from(`of ${who}, second`), { fields: { parent_id: top.id } });
    check(`${who} shares`, (await call('POST', `/entries/${entry.id}/permissions`, { as: who, json: { principal: { type: 'silicon', id: people.scout }, access: ['read'] } })).status < 300);
  }
  // Every table that names an account, and what is really in it.
  tables = await sql(`SELECT c.relname AS name, c.relrowsecurity AS rules, c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' WHERE n.nspname = 'briefcase' AND c.relkind = 'r'
    AND has_table_privilege('briefcase_accounts_api', c.oid, 'SELECT') ORDER BY 1`);
  for (const table of tables) table.count = Object.fromEntries((await sql(`SELECT org_id, count(*) AS n FROM briefcase.${table.name} GROUP BY 1`)).map((r) => [r.org_id, Number(r.n)]));
  check('every table that names an account has row rules', tables.every((t) => t.rules === 't'), tables.filter((t) => t.rules !== 't').map((t) => t.name));
});

await part('the same question, asked for each account', async () => {
  let compared = 0;
  for (const table of tables) {
    const count = async (who, of) => attemptCount(await attempt2(`${as(who)} SELECT count(*) AS n FROM briefcase.${table.name} WHERE org_id = '${people[of]}'`));
    for (const [who, other] of [['ben', 'eve'], ['eve', 'ben']]) {
      if (!table.count[people[other]]) continue;
      const others = await count(who, other), own = await count(who, who);
      check(`${table.name}: ${who} sees nothing of ${other}`, others === 0 || others === 'denied', others);
      if (own !== 'denied' && table.count[people[who]]) { check(`${table.name}: ${who} sees its own`, own > 0, own); compared += own > 0; }
      const nobody = attemptCount(await attempt2(`SELECT count(*) AS n FROM briefcase.${table.name}`));
      check(`${table.name}: without an account there is nothing`, nobody === 0 || nobody === 'denied' || /not set|required|unrecognized|invalid/i.test(nobody), nobody);
    }
  }
  check('enough tables had rows of both', compared >= 12, compared);
  const all = await sql(`${as('ben')} SELECT count(DISTINCT org_id) AS n FROM briefcase.entries`);
  check('a superuser sees both, so an API with such a user would fail here', Number(all[0].n) >= 2, all);
});

await part('changing, deleting and adding', async () => {
  let tried = 0;
  for (const table of tables.filter((t) => t.count[people.eve])) {
    const before = await one(`SELECT md5(string_agg(t::text, ',' ORDER BY t::text)) FROM briefcase.${table.name} t WHERE org_id = '${people.eve}'`);
    const refused = (did) => did === 'UPDATE 0' || did === 'DELETE 0' || /permission denied|row-level security/.test(did);
    const changed = await attempt(`${as('ben')} UPDATE briefcase.${table.name} SET org_id = org_id WHERE org_id = '${people.eve}'`, { user });
    check(`${table.name}: ben cannot change eve's`, refused(changed), changed);
    const deleted = await attempt(`${as('ben')} DELETE FROM briefcase.${table.name} WHERE org_id = '${people.eve}'`, { user });
    check(`${table.name}: ben cannot delete eve's`, refused(deleted), deleted);
    const columns = (await sql(`SELECT attname FROM pg_attribute WHERE attrelid = 'briefcase.${table.name}'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''`)).map((r) => `"${r.attname}"`).join(', ');
    const row = (await one(`SELECT to_jsonb(t)::text FROM briefcase.${table.name} t WHERE org_id = '${people.eve}' LIMIT 1`)).replaceAll("'", "''");
    const added = await attempt(`${as('ben')} INSERT INTO briefcase.${table.name} (${columns}) SELECT ${columns} FROM jsonb_populate_record(NULL::briefcase.${table.name}, '${row}')`, { user });
    check(`${table.name}: ben cannot add a row for eve`, /permission denied|row-level security/.test(added), added);
    check(`${table.name}: eve's rows are as before`, before === await one(`SELECT md5(string_agg(t::text, ',' ORDER BY t::text)) FROM briefcase.${table.name} t WHERE org_id = '${people.eve}'`));
    tried += 1;
  }
  check('enough tables were tried', tried >= 12, tried);
  const own = await attempt(`${as('ben')} UPDATE briefcase.entries SET name = name WHERE org_id = '${people.ben}' AND name = 'rows.txt'`, { user });
  check('ben can change its own', own === 'UPDATE 1', own);
});

await part('the worker finishes for good, with its own user, as Postgres 18 does it', async () => {
  // The rule that a file always has a current version is checked at the end of each transaction, by whoever made the change.
  const entry = await file('ben', 'for good.txt', Buffer.from('one'));
  await upload('ben', 'for good.txt', Buffer.from('two'));
  check('to the bin', (await call('DELETE', `/entries/${entry.id}`, { as: 'ben' })).status === 204);
  check('and back', (await call('POST', `/bin/${entry.id}/restore`, { as: 'ben' })).status === 200);
  check('to the bin again', (await call('DELETE', `/entries/${entry.id}`, { as: 'ben' })).status === 204);
  await sql(`UPDATE briefcase.entries SET purge_after = clock_timestamp() - interval '1 second' WHERE entry_id = '${entry.id}'`);
  await start('worker1');
  await until('the entry is gone', 60, async () => await one(`SELECT count(*) FROM briefcase.entries WHERE entry_id = '${entry.id}'`) === '0');
  check('no version is left', await one(`SELECT count(*) FROM briefcase.entry_versions WHERE entry_id = '${entry.id}'`) === '0');
  // An account that is deleted at Accounts loses everything, the one place where an owner's function changes files.
  await folder('scout', 'Mine');
  const mine = await file('scout', 'mine.txt', Buffer.from('mine'));
  const [{ name: held }] = await objects(mine.id);
  const count = () => one(`SELECT count(*) FROM briefcase.entries WHERE org_id = '${people.scout}'`).then(Number);
  const there = await count();
  check('it has files', there >= 3 && (await s3('HEAD', PRESENT, held)).ok, there);
  const told = await webhook('account.deleted', { uuid: people.scout, membership_id: `briefcase:${people.scout}` }, { id: randomUUID() });
  check('the message is taken', told.status === 204, told.status);
  await until('its files are gone', 90, async () => await count() === 0).catch(() => undefined);
  check('they are gone', await count() === 0 && (await versions(PRESENT, held)).length === 0, [await count(), await versions(PRESENT, held)]);
});

function attemptCount(answer) { return typeof answer === 'string' ? (/permission denied/.test(answer) ? 'denied' : answer) : Number(answer[0].n); }
function attempt2(text) { return sql(text, { user }).catch((error) => error.message); }
end(120);
