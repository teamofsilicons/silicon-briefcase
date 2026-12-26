// The programs start with the settings of deploy/pod.yaml, say whether they are well, and write logs a machine can read.
import { check, checkFiles, end, host, part, one, ready, sql, start, until, PORTS } from './kit.mjs';

const live = ['BRIEFCASE_ENVIRONMENT=production', 'BRIEFCASE_S3_ENDPOINT_URL=', 'BRIEFCASE_S3_FORCE_PATH_STYLE=', 'BRIEFCASE_PROOF_ISSUERS=', 'BRIEFCASE_PROOF_FIRST_PARTY_ISSUERS=',
  'SILICON_BRIEFCASE_BACKEND_URL=https://backend.briefcase.example', 'SILICON_BRIEFCASE_URL=https://briefcase.example', 'SILICON_ACCOUNTS_BACKEND_URL=https://accounts.example',
  'SILICON_ORGANIZATIONS_BACKEND_URL=https://organizations.example', 'SILICON_CONTACTS_BACKEND_URL=https://contacts.example'];
const get = (name, path) => fetch(`http://127.0.0.1:${PORTS[name]}${path}`).then(async (r) => [r.status, await r.text()]);

await part('the programs start as in production', async () => {
  for (const name of ['api1', 'worker1']) {
    await start(name, ...live);
    check(`${name} is alive`, (await get(name, '/healthz'))[0] === 200);
    const log = (await host('logs', name)).split('\n').filter(Boolean);
    check(`${name} writes JSON`, log.length > 0 && log.every((line) => { try { return JSON.parse(line).level; } catch { return false; } }), log.find((line) => !line.startsWith('{')));
  }
});

await part('nothing runs with more rights in the database than it needs', async () => {
  const seen = await sql(`SELECT DISTINCT a.application_name, a.usename, s.ssl, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb
    FROM pg_stat_activity a JOIN pg_stat_ssl s USING (pid) JOIN pg_roles r ON r.rolname = a.usename WHERE a.application_name IN ('briefcase-api', 'silicon-briefcase-worker') ORDER BY 1`);
  check('the API and the worker are their own users, over TLS', JSON.stringify(seen.map((r) => [r.application_name, r.usename, r.ssl, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb])) ===
    JSON.stringify([['briefcase-api', 'briefcase_accounts_api', 't', 'f', 'f', 'f', 'f'], ['silicon-briefcase-worker', 'briefcase_accounts_worker', 't', 'f', 't', 'f', 'f']]), seen);
  check('neither owns a table', await one("SELECT count(*) FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname IN ('briefcase_accounts_api', 'briefcase_accounts_worker')") === '0');
  check('neither can become another user', await one("SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname IN ('briefcase_accounts_api', 'briefcase_accounts_worker')") === '0');
  for (const user of ['briefcase_accounts_api', 'briefcase_accounts_worker']) {
    const made = await sql('CREATE TABLE briefcase.not_allowed (x int)', { user }).then(() => 'made', (error) => error.message);
    check(`${user} cannot make tables`, /permission denied/.test(made), made);
  }
});

await part('the check of all files proves nothing where there is nothing', async () => {
  const said = await checkFiles();
  check('with an empty database it is not right', said.code === 1 && said['files in the database'] === 0 && said.text.includes('NOT right'), said);
  const refused = await checkFiles('api');
  check("with the API's user it does not run", refused.code === 1 && /does not see every row/.test(refused.text), refused);
});

await part('the API does not serve with a user the row rules do not hold for', async () => {
  await host('start', 'powerful', ...live);
  const [code] = (await host('wait', 'powerful')).split(' ');
  check('it ends with an error', code !== '0', code);
  const log = await host('logs', 'powerful');
  check('and says why', /row|BYPASSRLS|isolat/i.test(log), log);
});

await part('health when the database is away', async () => {
  await sql("UPDATE pg_database SET datallowconn = false WHERE datname = 'briefcase'", { database: 'postgres' });
  await sql("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'briefcase'", { database: 'postgres' });
  try {
    for (const name of ['api1', 'worker1']) {
      check(`${name} is not ready`, await until('503', 15, async () => (await get(name, '/readyz'))[0] === 503));
      check(`${name} is alive`, (await get(name, '/healthz'))[0] === 200);
    }
  } finally { await sql("UPDATE pg_database SET datallowconn = true WHERE datname = 'briefcase'", { database: 'postgres' }); }
  for (const name of ['api1', 'worker1']) { await ready(name); check(`${name} comes back by itself`, true); }
});

await part('both end when they are told to', async () => {
  for (const name of ['api1', 'worker1']) {
    const started = Date.now();
    await host('term', name);
    check(`${name} is not ready any more`, await until('503', 5, async () => (await get(name, '/readyz').catch(() => [503]))[0] === 503));
    const [code] = (await host('wait', name)).split(' ');
    check(`${name} ends in time without an error`, code === '0' && Date.now() - started < 25_000, [code, Date.now() - started]);
  }
});
end(22);
