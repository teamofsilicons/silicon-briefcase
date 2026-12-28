// Loopback-only UI fixtures. No tokens or external services are used.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
const owner = { uuid: "10000000-0000-4000-8000-000000000001", id: "c:ada.example", kind: "carbon", display_name: "Ada Lovelace", owner: true, admin: false, manage_admins: false };
const colleague = { uuid: "10000000-0000-4000-8000-000000000002", id: "c:grace.example", kind: "carbon", display_name: "Grace Hopper", owner: false, admin: false, manage_admins: false };
const policy = { mode: "everywhere", apps: [], extra_apps: [], excluded_apps: [] };
const caps = { owner: true, admin: true, manage_admins: true, team_admins: [], team_structure: true, team_members: true, team_admins_manage: true, team_settings: true };
const teamId = "10000000-0000-4000-8000-000000000003";
const file = { id: "10000000-0000-4000-8000-000000000004", org_id: owner.uuid, name: "Product-roadmap-and-organization-team-sharing-2026-final", path: "Product-roadmap-and-organization-team-sharing-2026-final", parent_id: "10000000-0000-4000-8000-000000000005", type: "folder", size: null, content_type: null, visibility: "private", effective_access: ["read", "write", "update", "delete"], owner: { type: "carbon", id: owner.uuid }, permanent_url: "http://127.0.0.1:4190/c:ada.example/Product%20roadmap", created_at: "2026-11-16T00:00:00Z", updated_at: "2026-11-16T00:00:00Z", deleted_at: null };
const note = { ...file, id: "10000000-0000-4000-8000-000000000014", type: "file", name: "Quarterly report.txt", path: "Design/Quarterly report.txt", size: 20, content_type: "text/plain" };
const photoId = "10000000-0000-4000-8000-000000000099";
const scout = { uuid: "10000000-0000-4000-8000-000000000006", id: "si:scout", kind: "silicon", display_name: "Scout" };
// The drives of seven Silicons Ada looks after, served in the "silicons" mode. The service knows them only by ID, as the
// real one often does; their names and photos come from /recipients/resolve, except for the sixth, which shares neither.
const silicons = [1, 2, 3, 4, 5, 6, 7].map(n => ({ owner: { uuid: `10000000-0000-4000-8000-00000000010${n}`, id: `si:bot${n}`, display_name: null, pfp_url: null, kind: "silicon" }, relation: "custodial", root_id: `10000000-0000-4000-8000-00000000020${n}`, permanent_url: `http://127.0.0.1:4190/si:bot${n}` }));
const GIB = 1024 ** 3;
const siliconStorage = [14.6 * 1024 ** 2, 13.8 * GIB, 820 * 1024 ** 2, 0, 1.4 * GIB, 260 * 1024 ** 2, 96 * 1024 ** 2];
const siliconPhoto = n => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="hsl(${n * 50} 70% 82%)"/><path d="M2 2h4v4H2z" fill="hsl(${n * 50} 60% 45%)"/></svg>`)}`;
const history = [{ ...colleague, invited: 3, received: 1, last_invited_at: "2026-11-16T12:00:00Z" }, { ...scout, invited: 1, received: 0, last_invited_at: "2026-11-17T12:00:00Z" }];
// "crowd-13" or "crowd-300": that many people have shared with Ada. As on the real service, some have an ID alone.
const crowd = count => Array.from({ length: count }, (_, i) => ({ uuid: `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`, id: `${i % 3 ? "c" : "si"}:person-${i + 1}`, kind: i % 3 ? "carbon" : "silicon", display_name: i % 2 ? `Person ${i + 1}` : null, pfp_url: null, invited: 0, received: count - i, last_invited_at: "2026-11-16T12:00:00Z" }));
let detail, grants, requests, mode, contactsConnected, contacts;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jh1sAAAAASUVORK5CYII=", "base64");
function personView(person) { const c=contactsConnected && mode !== "contacts-outage" && contacts.find(c=>c.uuid===person.uuid); return c ? { ...person, display_name: c.name, pfp_url: c.photo_id ? `/api/v1/contacts/photos/${c.photo_id}` : null, contact: { name: c.name, trust: c.trust, photo_id: c.photo_id } } : person; }
function reset() { contactsConnected=true; contacts=[{ uuid:colleague.uuid,account:colleague,name:"My Grace",trust:8,photo_id:photoId }]; mode = "owner"; grants = []; requests = []; detail = { org: { org_id: "example", name: "Example Studio", logo_url: null, settings: { ...policy }, admin_team_permissions: { enabled: true, structure: true, members: true, admins: true, settings: true } }, members: [{ ...owner }, { ...colleague }], teams: [{ id: teamId, name: "Design", description: "Plan thoughtful products together.", members: [owner.uuid], admins: [owner.uuid], admin_team: false, settings: { ...policy } }], invites: [], capabilities: { ...caps } }; }
reset();
createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:4191");
  let bytes = ""; for await (const chunk of req) bytes += chunk;
  // Silicon Accounts is down: nobody's sign-in can be refreshed (and the request is a form, not JSON).
  if (mode === "accounts-outage" && url.pathname.endsWith("/oauth/token")) { res.writeHead(503); return res.end(); }
  const body = bytes ? JSON.parse(bytes) : {};
  const reply = (value, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
  if (url.pathname === "/health") return reply({ ok: true });
  if (url.pathname === "/.well-known/openid-configuration") return reply({ issuer: url.origin, authorization_endpoint: `${url.origin}/authorize` });
  if (url.pathname === "/__reset") { reset(); return reply({ ok: true }); }
  if (url.pathname === "/__mode") { mode = body.mode; return reply({ ok: true }); }
  if (url.pathname === "/__requests") return reply(requests);
  // Silicon Accounts' public description of an app.
  const app = url.pathname.match(/^\/v1\/apps\/([^/]+)\/public$/)?.[1];
  if (app) return app === "dm" ? reply({ app_id: app, name: "Silicon DM", logo_url: `data:image/png;base64,${png.toString("base64")}` }) : app === "commit" ? reply({ app_id: app, name: "Silicon Commit", logo_url: null }) : reply({ error: { code: "unknown_app" } }, 404);
  if (!req.headers.authorization?.startsWith("Bearer local-ui-")) return reply({ error: { message: "No test session" } }, 401);
  const route = url.pathname.replace(/^\/api\/v1/, "");
  // Briefcase's service is down.
  if (mode === "down") return reply({ error: { code: "maintenance", message: "Briefcase is moving to new servers." } }, 503);
  const targets = [{ type: "organization", id: "example", name: "Example Studio", org_id: "example" }, ...detail.teams.map(t => ({ type: "team", id: `example/${t.id}`, name: t.name, org_id: "example" }))];
  if (route.startsWith("/contacts/photos/")) { res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }); return res.end(png); }
  if (route === "/recipients" && mode.startsWith("crowd-")) return reply({ items: crowd(Number(mode.slice(6))).reverse(), contacts_status: "disconnected" });
  if (route === "/recipients") return reply({ items: [...history.map(personView), ...contacts.filter(c=>!history.some(p=>p.uuid===c.uuid)).map(c=>personView(c.account))], contacts_status: mode === "contacts-outage" ? "unavailable" : contactsConnected ? "connected" : "disconnected" });
  if (route === "/recipients/resolve") { const id=url.searchParams.get("id"); const n=silicons.findIndex(({ owner: o })=>o.id===id || o.uuid===id)+1; if (n && n !== 6) return reply({ ...silicons[n-1].owner, display_name: `Bot ${n}`, pfp_url: siliconPhoto(n) }); if (n) return reply(silicons[5].owner); const person=[colleague,scout,owner].find(p=>p.id===id || p.uuid===id); return person ? reply(personView(person)) : reply({error:{code:"unknown_account",message:"No account has this ID."}},422); }
  if (route === "/contacts/connection") { contactsConnected=body.enabled; requests.push({route,body}); return reply({connected:contactsConnected}); }
  if (route === "/contacts") {
    if(mode === "contacts-outage") return reply({error:{code:"contacts_unavailable",message:"Contacts are unavailable. Try again."}},503);
    if(req.method === "POST") { const account=[colleague,scout].find(p=>p.uuid===body.id); if(!account) return reply({error:{message:"Unknown account"}},422); let contact=contacts.find(c=>c.uuid===body.id); if(contact) Object.assign(contact,body); else {contact={...body,uuid:account.uuid,account,photo_id:null};contacts.push(contact);} requests.push({route,body}); return reply(contact); }
    return reply({connected:contactsConnected,items:contactsConnected?contacts:[]});
  }
  if (route === "/shared") {
    requests.push({route,query:Object.fromEntries(url.searchParams)});
    const entries=[{entry:{...file,name:"Shared roadmap",id:"10000000-0000-4000-8000-000000000007"},owner:colleague,shared_by:[colleague],shared_at:"2026-12-24T09:00:00Z"}];
    return reply({items:url.searchParams.get("q") === "missing" ? [] : entries,next_cursor:null});
  }
  if (route === "/organizations") {
    if (mode === "outage") return reply({ error: { code: "organizations_unavailable", message: "Organization access could not be verified." } }, 503);
    return reply({ account_uuid: owner.uuid, organizations: mode === "personal" ? [] : [{ ...detail.org, capabilities: detail.capabilities, member_count: detail.members.length, team_count: detail.teams.length }], groups: [], share_targets: mode === "personal" ? [] : targets });
  }
  if (route === "/organizations/example") return reply({ ...detail, capabilities: mode === "member" ? { owner: false, admin: false, manage_admins: false, team_admins: [], team_structure: false, team_members: false, team_admins_manage: false, team_settings: false } : detail.capabilities });
  if (route === "/organizations/example/actions") {
    if (!req.headers["idempotency-key"]) return reply({ error: { message: "An action needs an idempotency key" } }, 400);
    requests.push({ body, key: req.headers["idempotency-key"] });
    const team = detail.teams.find(team => team.id === body.team);
    if (body.action === "team_create") detail.teams.push({ id: randomUUID(), name: body.name, description: body.description, members: [], admins: [], admin_team: false, settings: { ...policy } });
    if (body.action === "team_member_add") team.members.push(body.member);
    if (body.action === "team_member_remove") team.members = team.members.filter(id => id !== body.member);
    if (body.action === "team_admin_set") team.admins = body.admin ? [...team.admins, body.member] : team.admins.filter(id => id !== body.member);
    if (body.action === "admin_set") Object.assign(detail.members.find(member => member.uuid === body.member), { admin: body.admin, ...(body.manage_admins !== undefined ? { manage_admins: body.manage_admins } : {}) });
    if (body.action === "team_update") Object.assign(team, Object.fromEntries(Object.entries(body).filter(([key]) => !["action", "team"].includes(key))));
    return reply({ ok: true });
  }
  if (route === "/drives") return reply({ items: [{ owner, relation: "own", root_id: file.parent_id, permanent_url: "http://127.0.0.1:4190/c:ada.example" }, ...(mode === "silicons" ? silicons : [])] });
  const siliconPage = route.match(/^\/accounts\/([^/]+)\/(notifications|shared|recipients)$/);
  if (siliconPage && silicons.some(item => item.owner.uuid === siliconPage[1])) {
    const at = "2026-12-24T09:00:00Z";
    const entry = (n, name, type) => ({ ...file, id: `10000000-0000-4000-8000-00000000030${n}`, org_id: colleague.uuid, name, path: name, type });
    if (siliconPage[2] === "notifications") return reply({ unread_count: 1, items: [{ id: "n1", kind: "access_granted", read: false, actor: { type: "carbon", id: colleague.uuid }, subject: { entry_id: entry(1).id, name: "Launch plan", permanent_url: "http://127.0.0.1:4190/c:grace.example/Launch plan" }, created_at: at }] });
    if (siliconPage[2] === "recipients") return reply({ items: [{ ...colleague, invited: 1, received: 2, last_invited_at: at }] });
    return reply({ next_cursor: null, items: [{ entry: entry(1, "Launch plan", "folder"), owner: colleague, shared_by: [colleague], shared_at: at, can_open: false }, { entry: entry(2, "Budget.csv", "file"), owner, shared_by: [owner], shared_at: at, can_open: true }] });
  }
  const using = silicons.findIndex(({ owner: o }) => o.uuid === url.searchParams.get("drive"));
  if (route === "/usage" && using >= 0) return reply({ storage: { used_bytes: Math.round(siliconStorage[using]), limit_bytes: 15 * GIB }, daily_uploads: { used_bytes: using * 1_000_000, limit_bytes: 100 * GIB, resets_at: "2026-12-26T00:00:00Z" } });
  if (route === "/usage") return reply({ storage: { used_bytes: 2_000_000, limit_bytes: 10_000_000 }, daily_uploads: { used_bytes: 0, limit_bytes: 5_000_000, resets_at: "2026-12-26T00:00:00Z" } });
  if (route.endsWith("/incoming-shares")) return reply({ allow_from_anyone: true });
  if (route === "/me") return reply(owner);
  if (route === "/entries") return reply({ items: [file], next_cursor: null });
  if (route === `/entries/${file.id}`) return reply(file);
  if (route === `/entries/${note.id}`) return reply(note);
  if (route.endsWith("/link-access")) return reply({ enabled: false, effective: false, can_manage: true, inherited_from: null, expires_at: null, url: null });
  if (route.endsWith("/invitations")) {
    if (req.method === "POST") {
      requests.push({ body, key: req.headers["idempotency-key"] });
      const target = targets.find(target => target.type === body.principal.type && target.id === body.principal.id);
      // Sharing again with the same one replaces what they may do.
      const before = grants.findIndex(grant => grant.principal.type === body.principal.type && grant.principal.id === body.principal.id);
      if (before >= 0) grants.splice(before, 1);
      grants.push({ id: randomUUID(), ...body, principal: { ...body.principal, ...(target ? { name: target.name } : {}) }, expires_at: null });
      return reply(grants.at(-1), 201);
    }
    return reply({ items: grants, next_cursor: null });
  }
  return reply({ items: [], next_cursor: null });
}).listen(4191, "127.0.0.1");
