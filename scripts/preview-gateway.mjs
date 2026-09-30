#!/usr/bin/env node
/**
 * Local, synthetic browser gateway for design review. Never a deployment server.
 * Run: node scripts/preview-gateway.mjs --demo
 * All data is disposable and held in memory; restarting resets the workspace.
 * This process has no credentials, production API client, or outbound requests.
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import * as zlib from "node:zlib";

if (!process.argv.includes("--demo") || process.env.NODE_ENV === "production") {
  console.error("Development fixture only. Start explicitly with --demo outside production.");
  process.exit(1);
}

const port = Number(process.env.BRIEFCASE_PREVIEW_PORT || 4318);
const org = "studio-demo";
const actor = { type: "carbon", public_id: "c:alex-demo" };
const environment = { id: "00000000-0000-4000-8000-000000000001", name: "Demo · synthetic files" };
const fullAccess = ["read", "write", "update", "delete", "manage_permissions"];
const entries = new Map();
const contents = new Map();
const invitations = new Map();
const links = new Map();
const versions = new Map();
const logs = new Map();
const operations = new Map();
const ago = (hours) => new Date(Date.now() - hours * 3600000).toISOString();
const expires = (minutes) =>
  minutes ? new Date(Date.now() + minutes * 60000).toISOString() : null;
const location = (path) => `/org/${org}/${path.split("/").map(encodeURIComponent).join("/")}`;

function add(path, type = "folder", options = {}) {
  const entry = {
    id: options.id || randomUUID(),
    name: path.split("/").at(-1),
    path,
    type,
    root_type: path.startsWith("public")
      ? "public"
      : path.startsWith("private")
        ? "private"
        : "tag",
    size: type === "file" ? 2480 : null,
    updated_at: ago(2),
    content_type: type === "file" ? "text/markdown" : null,
    render: null,
    effective_access: [...fullAccess],
    visibility: path.startsWith("public") ? "public" : "private",
    owner: { type: actor.type, id: actor.public_id },
    permanent_url: location(path),
    deleted_at: null,
    self_destruct_at: null,
    ...options,
  };
  entries.set(entry.id, entry);
  if (entry.root_type === "tag") entry.tag = path.split("/")[0].toLowerCase().replaceAll(" ", "-");
  if (type === "file") {
    const content =
      options.content ||
      `# ${entry.name.replace(/\.[^.]+$/, "")}\n\nThis is a synthetic file in the Briefcase design preview.\n\n## Overview\n\nA shared space for thoughtful work. Keep the latest files, decisions, and references together so everyone can move forward with confidence.\n\n## Next steps\n\n- Review the latest direction\n- Share feedback with your team\n- Prepare the final delivery\n\n> Demo content only. No organisation data is connected.\n`;
    contents.set(entry.id, Buffer.from(content));
    delete entry.content;
    versions.set(
      entry.id,
      [3, 2, 1].map((number) => ({
        id: randomUUID(),
        number,
        sha256: "a1b2c3d4e5f6".repeat(5).slice(0, 64),
        source: number === 3 ? "Browser upload" : "Previous upload",
        size: entry.size,
        created_at: ago((3 - number) * 48 + 2),
        created_by: { id: actor.public_id },
      })),
    );
  }
  invitations.set(entry.id, [
    {
      id: randomUUID(),
      principal: { type: "carbon", id: "c:maya-demo" },
      access: ["read", "update"],
      inherit: type === "folder",
      expires_at: null,
    },
    {
      id: randomUUID(),
      principal: { type: "tag", id: "design-team" },
      access: ["read"],
      inherit: type === "folder",
      expires_at: null,
    },
  ]);
  links.set(entry.id, {
    can_manage: true,
    enabled: false,
    effective: false,
    inherited_from: null,
    url: location(path),
    expires_at: null,
  });
  logs.set(entry.id, [
    {
      action: "entry.updated.v1",
      actor_type: "carbon",
      actor_id: "c:maya-demo",
      metadata: {},
      app_id: null,
      occurred_at: ago(2),
    },
    {
      action: "entry.access_granted.v1",
      actor_type: "carbon",
      actor_id: actor.public_id,
      metadata: {},
      app_id: null,
      occurred_at: ago(26),
    },
    {
      action: "entry.created.v1",
      actor_type: "carbon",
      actor_id: actor.public_id,
      metadata: {},
      app_id: null,
      occurred_at: ago(72),
    },
  ]);
  return entry;
}

add("public", "folder", { name: "Public", id: "demo-public" });
add("private", "folder", { name: "Private", id: "demo-private" });
add(`private/${actor.public_id}`, "folder", { name: "My files", id: "demo-my-files" });
add("Brand studio", "folder", { id: "demo-brand" });
add("Product design", "folder", { id: "demo-product", updated_at: ago(5) });
add("Team library", "folder", { id: "demo-team", updated_at: ago(24) });
add("Brand studio/Brand guidelines.md", "file", {
  id: "demo-guidelines",
  size: 48200,
  content:
    "# Brand guidelines\n\n## A clear point of view\n\nOur identity is built on clarity, confidence, and care. Every detail should make work feel a little more considered.\n\n## Colour\n\nOur signature blue is **#1F5FB8**. Use it with purpose: to guide attention, signal action, and connect the experience.\n\n| Role | Colour |\n| --- | --- |\n| Accent | #1F5FB8 |\n| Canvas | #F7F8FA |\n| Ink | #202632 |\n\n## Voice\n\nBe direct. Be helpful. Give people enough context to act with confidence.\n\n> This document is synthetic demo content for interface review.\n",
});
add("Brand studio/Campaign brief.md", "file", { size: 24600, updated_at: ago(4) });
add("Brand studio/Launch checklist.csv", "file", {
  size: 8250,
  content_type: "text/csv",
  updated_at: ago(20),
  content:
    "Deliverable,Owner,Status,Due\nBrand guidelines,Maya,In review,02 Oct\nLanding page,Alex,In progress,04 Oct\nLaunch email,Sam,Ready,05 Oct\nPress kit,Maya,In progress,06 Oct\n",
});
add("Brand studio/Photography", "folder", { updated_at: ago(22) });
add("Brand studio/Logo explorations", "folder", { updated_at: ago(46) });
add("Brand studio/Creative direction.txt", "file", {
  size: 13400,
  content_type: "text/plain",
  updated_at: ago(52),
});
add("Brand studio/Design tokens.json", "file", {
  size: 5690,
  content_type: "application/json",
  updated_at: ago(72),
  content: JSON.stringify(
    {
      colors: { accent: "#1F5FB8", canvas: "#F7F8FA", ink: "#202632" },
      spacing: [4, 8, 12, 16, 24, 32],
      radius: { control: 8, card: 12 },
    },
    null,
    2,
  ),
});
add("Brand studio/Archive", "folder", { updated_at: ago(120) });
add("Product design/Design principles.md", "file", { size: 19600, updated_at: ago(1) });
add("Product design/Research synthesis.md", "file", { size: 82500, updated_at: ago(8) });
add("Product design/Component inventory.csv", "file", {
  size: 16900,
  content_type: "text/csv",
  updated_at: ago(15),
  content:
    "Component,Status,Owner\nButtons,Complete,Alex\nNavigation,In review,Maya\nFile cards,Complete,Alex\nDialogs,In progress,Sam\n",
});
add("Team library/Working together.md", "file", { size: 32700, updated_at: ago(12) });
add("Team library/Meeting notes", "folder", { updated_at: ago(20) });
add("public/Welcome to the studio.md", "file", { size: 17400, updated_at: ago(24) });
const shareFolder = add("public/Studio launch kit", "folder", { id: "demo-share-kit" });
add("public/Studio launch kit/Welcome.md", "file", {
  id: "demo-share-welcome",
  size: 18600,
  content:
    "# A little more together\n\nWelcome to the studio launch kit. This shared folder brings the essentials into one place.\n\n## The idea\n\nMake every detail feel intentional. Give people space to do their best work, and a clear path to what comes next.\n\n## Inside the kit\n\n- **Welcome** — the story and a few useful starting points\n- **Launch checklist** — a simple view of the work ahead\n\n> This is an explicitly shared synthetic demo folder. No real organisation data is connected.\n",
});
add("public/Studio launch kit/Launch checklist.csv", "file", {
  id: "demo-share-checklist",
  size: 4800,
  content_type: "text/csv",
  content:
    "Deliverable,Owner,Status\nBrand story,Studio team,Ready\nLaunch assets,Design team,In review\nAnnouncement,Editorial team,Ready\n",
});
add("public/Studio launch kit/Next chapter", "folder", { id: "demo-share-empty" });
Object.assign(links.get(shareFolder.id), { enabled: true, effective: true });
add(`private/${actor.public_id}/Ideas for tomorrow.md`, "file", { size: 6700, updated_at: ago(3) });
add(`private/${actor.public_id}/Early exploration.md`, "file", {
  size: 5300,
  updated_at: ago(96),
  deleted_at: ago(48),
});

const notices = [
  {
    id: "demo-notice-1",
    kind: "access_granted",
    read: false,
    actor: { type: "carbon", id: "c:maya-demo" },
    subject: {
      entry_id: "demo-guidelines",
      name: "Brand guidelines.md",
      path: "Brand studio/Brand guidelines.md",
    },
    access: ["read", "update"],
    decision: null,
    created_at: ago(1),
  },
  {
    id: "demo-notice-2",
    kind: "access_granted",
    read: false,
    actor: { type: "carbon", id: "c:sam-demo" },
    subject: { entry_id: "demo-product", name: "Product design", path: "Product design" },
    access: ["read"],
    decision: null,
    created_at: ago(5),
  },
  {
    id: "demo-notice-3",
    kind: "access_revoked",
    read: true,
    actor: { type: "carbon", id: actor.public_id },
    subject: null,
    access: null,
    decision: null,
    created_at: ago(30),
  },
];

function error(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function entryAt(path) {
  return [...entries.values()].find((entry) => entry.path === path && !entry.deleted_at);
}
function publicAccess(entry) {
  const own = links.get(entry.id);
  if (own?.enabled && (!own.expires_at || new Date(own.expires_at).getTime() > Date.now()))
    return true;
  const parentPath = entry.path.split("/").slice(0, -1).join("/");
  const parent = parentPath && entryAt(parentPath);
  return !!parent && publicAccess(parent);
}
function publicEntry(entry) {
  const { id, name, path, content_type, size, type: entry_type } = entry;
  return { id, name, path, content_type, size, entry_type };
}
function session(testing) {
  return {
    authenticated: true,
    org,
    organizations: [org],
    actor,
    testing,
    test_environment: testing ? environment : null,
  };
}
function archive(entry) {
  if (typeof zlib.zstdCompressSync !== "function")
    throw error("Folder demo downloads need a Node version with Zstandard support.", 501);
  const blocks = [];
  for (const child of entries.values()) {
    if (child.type !== "file" || child.deleted_at || !child.path.startsWith(`${entry.path}/`))
      continue;
    const name = child.path.slice(entry.path.length + 1);
    if (Buffer.byteLength(name) > 100)
      throw error("This demo archive supports paths up to 100 bytes.", 422);
    const content = contents.get(child.id) || Buffer.alloc(0);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    for (const [offset, width, value] of [
      [100, 8, 0o644],
      [108, 8, 0],
      [116, 8, 0],
      [124, 12, content.length],
      [136, 12, Math.floor(Date.now() / 1000)],
    ]) {
      header.write(value.toString(8).padStart(width - 1, "0") + "\0", offset, width);
    }
    header.fill(32, 148, 156);
    header.write("0", 156);
    header.write("ustar\0", 257, 6);
    header.write("00", 263);
    header.write(
      [...header]
        .reduce((sum, byte) => sum + byte, 0)
        .toString(8)
        .padStart(6, "0") + "\0 ",
      148,
      8,
    );
    blocks.push(header, content, Buffer.alloc((512 - (content.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.zstdCompressSync(Buffer.concat(blocks));
}
function sendContent(response, entry, attachment = false) {
  if (entry.type === "folder" && !attachment) throw error("Choose a file to preview.");
  const folder = entry.type === "folder";
  const content = folder ? archive(entry) : contents.get(entry.id) || Buffer.alloc(0);
  const name = folder ? `${entry.name}.tar.zst` : entry.name;
  response.writeHead(200, {
    "Content-Type": folder ? "application/zstd" : entry.content_type || "application/octet-stream",
    "Content-Length": content.length,
    "Content-Disposition": `${attachment ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'self'",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(content);
}
function log(entry, action) {
  entry.updated_at = new Date().toISOString();
  logs.get(entry.id)?.unshift({
    action: `entry.${action}.v1`,
    actor_type: actor.type,
    actor_id: actor.public_id,
    metadata: {},
    app_id: null,
    occurred_at: entry.updated_at,
  });
}
function page(items, url) {
  const offset = Number(url.searchParams.get("cursor") || 0);
  return {
    items: items.slice(offset, offset + 30),
    next_cursor: offset + 30 < items.length ? String(offset + 30) : null,
  };
}
function validateName(name) {
  if (typeof name !== "string" || !name.trim() || /[/\\]/.test(name))
    throw error("Enter a folder or file name without slashes.");
  return name.trim();
}
function setPath(entry, path) {
  const old = entry.path;
  for (const child of entries.values()) {
    if (child.id === entry.id || child.path.startsWith(`${old}/`)) {
      child.path = path + child.path.slice(old.length);
      child.permanent_url = location(child.path);
      if (links.has(child.id)) links.get(child.id).url = child.permanent_url;
    }
  }
  entry.name = path.split("/").at(-1);
}
function filtered(items, filter) {
  if (!filter) return items;
  const extension = /\bis:([\w-]+)/.exec(filter)?.[1];
  const contains = /\bcontains:(?:'([^']*)'|"([^"]*)"|(\S+))/.exec(filter);
  if (extension)
    items = items.filter((entry) =>
      extension === "folder"
        ? entry.type === "folder"
        : extension === "file"
          ? entry.type === "file"
          : entry.name.toLowerCase().endsWith(`.${extension.toLowerCase()}`),
    );
  if (contains)
    items = items.filter((entry) =>
      entry.name.toLowerCase().includes((contains[1] || contains[2] || contains[3]).toLowerCase()),
    );
  if (/\bsort:newest|\blast:/.test(filter))
    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  if (/\bsort:oldest|\bfirst:/.test(filter))
    items.sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  const take = /\b(?:last|first):(\d+)/.exec(filter)?.[1];
  return take ? items.slice(0, Number(take)) : items;
}
async function readBody(request, binary = false) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 10 * 1024 * 1024) throw error("Demo uploads are limited to 10 MiB.", 413);
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  if (binary) return body;
  try {
    return body.length ? JSON.parse(body.toString()) : {};
  } catch {
    throw error("Invalid JSON body.");
  }
}

const server = createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Briefcase-Preview", "synthetic-local-only");
  const send = (value, status = 200) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(value));
  };
  try {
    const url = new URL(request.url || "/", `http://127.0.0.1:${port}`);
    const path = url.pathname.replace(/^\/browser/, "");
    const method = request.method || "GET";
    const selectors = url.searchParams.getAll("test_environment");
    if (selectors.length > 1 || (selectors.length === 1 && selectors[0] !== environment.id))
      throw error("This demo only supports its explicitly named testing environment.");
    const testing = selectors.length === 1;
    if (path === "/health") return send({ preview: true, synthetic: true, org });
    if (path === "/telemetry") {
      response.writeHead(204);
      response.end();
      return;
    }
    if (path === "/public") {
      const entry = entryAt(url.searchParams.get("path"));
      if (url.searchParams.get("org") !== org || !entry || !publicAccess(entry))
        throw error("This shared file was not found.", 404);
      const view = url.searchParams.get("view") || "metadata";
      if (view === "metadata") return send(publicEntry(entry));
      if (view === "contents") {
        if (entry.type !== "folder") throw error("Choose a folder to browse.");
        return send(
          page(
            [...entries.values()]
              .filter(
                (child) =>
                  !child.deleted_at &&
                  child.path.split("/").slice(0, -1).join("/") === entry.path &&
                  publicAccess(child),
              )
              .map(publicEntry),
            url,
          ),
        );
      }
      if (view === "inline" || view === "attachment")
        return sendContent(response, entry, view === "attachment");
      throw error("Invalid public view.");
    }
    if (path === "/login/start") {
      const body = await readBody(request);
      response.setHeader(
        "Set-Cookie",
        "briefcase_demo_signed_out=; Path=/; SameSite=Strict; Max-Age=0",
      );
      return send({
        redirect_url:
          typeof body.return_to === "string" && body.return_to.startsWith(`/org/${org}/`)
            ? body.return_to
            : "/",
      });
    }
    if (path === "/session") {
      if (method === "DELETE") {
        response.setHeader("Set-Cookie", "briefcase_demo_signed_out=1; Path=/; SameSite=Strict");
        return send({ authenticated: false });
      }
      if (request.headers.cookie?.includes("briefcase_demo_signed_out=1"))
        return send({ authenticated: false }, 401);
      if (method === "PATCH") {
        const body = await readBody(request);
        if (body.org !== org)
          throw error("Only the synthetic studio-demo workspace is available.", 403);
      }
      return send(session(testing));
    }
    if (path === "/environments/enter") return send(session(true));
    if (path === "/usage")
      return send({
        storage: {
          used_bytes: 13.8 * 1024 ** 3,
          limit_bytes: 50 * 1024 ** 3,
          remaining_bytes: 36.2 * 1024 ** 3,
        },
        daily_uploads: {
          used_bytes: 218 * 1024 ** 2,
          limit_bytes: 5 * 1024 ** 3,
          remaining_bytes: 5 * 1024 ** 3 - 218 * 1024 ** 2,
          resets_at: new Date(new Date().setUTCHours(24, 0, 0, 0)).toISOString(),
        },
      });
    if (path.startsWith("/notifications")) {
      if (path === "/notifications/read" && method === "POST")
        notices.forEach((notice) => {
          notice.read = true;
        });
      return send({
        items: notices,
        unread_count: notices.filter((notice) => !notice.read).length,
      });
    }
    if (path === "/storage/configuration")
      throw error(
        "Storage configuration is unavailable in this local demo. No AWS requests are made.",
        403,
      );
    if (path === "/resolve") {
      const entry = entryAt(url.searchParams.get("path"));
      if (!entry) throw error("This file or folder was not found.", 404);
      return send(entry);
    }
    if (path === "/search") {
      const query = (url.searchParams.get("q") || "").toLowerCase();
      return send(
        [...entries.values()]
          .filter(
            (entry) =>
              !entry.deleted_at &&
              (entry.name.toLowerCase().includes(query) ||
                contents.get(entry.id)?.toString().toLowerCase().includes(query)),
          )
          .map((entry) => ({ entry })),
      );
    }
    if (path === "/bin")
      return send(
        page(
          [...entries.values()].filter((entry) => entry.deleted_at),
          url,
        ),
      );
    if (path === "/entries" && method === "GET") {
      const parent = url.searchParams.get("path") || "";
      const filter = url.searchParams.get("filter") || "";
      const all = [...entries.values()].filter((entry) => !entry.deleted_at);
      const items =
        /\blast:/.test(filter) && !parent
          ? all.filter((entry) => entry.type === "file")
          : all.filter((entry) => entry.path.split("/").slice(0, -1).join("/") === parent);
      return send(page(filtered(items, filter), url));
    }
    if (path === "/entries" && method === "POST") {
      const body = await readBody(request);
      if (operations.has(body.operation_id)) return send(operations.get(body.operation_id));
      const name = validateName(body.name);
      const parent =
        body.parent ||
        (body.root_type === "private"
          ? `private/${actor.public_id}`
          : body.root_type === "public"
            ? "public"
            : "");
      const entryPath = [parent, name].filter(Boolean).join("/");
      if (entryAt(entryPath)) throw error("A folder with that name already exists.", 409);
      const entry = add(entryPath, "folder", {
        tag: body.tag,
        updated_at: new Date().toISOString(),
      });
      operations.set(body.operation_id, entry);
      return send(entry, 201);
    }
    if (path === "/upload" && method === "POST") {
      const content = await readBody(request, true);
      const key = url.searchParams.get("operation_id");
      if (operations.has(key)) return send(operations.get(key));
      const name = validateName(url.searchParams.get("name"));
      const entryPath = `${url.searchParams.get("parent")}/${name}`;
      const entry = entryAt(entryPath) || add(entryPath, "file");
      entry.size = content.length;
      entry.content_type = url.searchParams.get("content_type") || "application/octet-stream";
      entry.self_destruct_at = expires(Number(url.searchParams.get("self_destruct_minutes")));
      contents.set(entry.id, content);
      log(entry, "uploaded");
      operations.set(key, entry);
      return send(entry, 201);
    }
    const restore = /^\/bin\/([^/]+)\/restore$/.exec(path);
    if (restore && method === "POST") {
      const entry = entries.get(restore[1]);
      if (!entry) throw error("File not found.", 404);
      entry.deleted_at = null;
      log(entry, "restored");
      return send(entry);
    }
    const match = /^\/entries\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (!match) throw error("This route is not implemented by the local design fixture.", 404);
    const entry = entries.get(match[1]);
    if (!entry) throw error("File not found.", 404);
    const subpath = match[2] || "";
    if (subpath === "content") {
      return sendContent(response, entry, url.searchParams.get("download") === "true");
    }
    if (subpath === "versions" && method === "GET")
      return send(page(versions.get(entry.id) || [], url));
    if (/^versions\/[^/]+\/restore$/.test(subpath) && method === "POST") {
      const history = versions.get(entry.id) || [];
      const chosen = history.find((version) => version.id === subpath.split("/")[1]);
      if (!chosen) throw error("Version not found.", 404);
      history.unshift({
        ...chosen,
        id: randomUUID(),
        number: (history[0]?.number || 0) + 1,
        source: `Restored version ${chosen.number}`,
        created_at: new Date().toISOString(),
      });
      log(entry, "version_restored");
      return send(entry);
    }
    if (subpath === "logs") return send(page(logs.get(entry.id) || [], url));
    if (subpath === "link-access") {
      const link = links.get(entry.id);
      if (method === "PUT") {
        const body = await readBody(request);
        Object.assign(link, {
          enabled: !!body.enabled,
          effective: !!body.enabled,
          expires_at: expires(body.expires_in_minutes),
        });
        log(entry, "link_access_updated");
      }
      return send({
        ...link,
        effective: publicAccess(entry),
        inherited_from:
          !link.enabled && publicAccess(entry)
            ? entry.path.split("/").slice(0, -1).join("/")
            : null,
      });
    }
    if (subpath === "invitations") {
      const grants = invitations.get(entry.id);
      if (method === "POST") {
        const body = await readBody(request);
        const grant = {
          id: randomUUID(),
          principal: body.principal,
          access: body.access,
          inherit: !!body.inherit,
          expires_at: expires(body.expires_in_minutes),
        };
        grants.push(grant);
        log(entry, "access_granted");
        return send(grant, 201);
      }
      return send(page(grants, url));
    }
    if (subpath.startsWith("invitations/")) {
      const grants = invitations.get(entry.id);
      const index = grants.findIndex((grant) => grant.id === subpath.split("/")[1]);
      if (index === -1) throw error("Invitation not found.", 404);
      if (method === "DELETE") {
        grants.splice(index, 1);
        log(entry, "access_revoked");
        return send({ deleted: true });
      }
      const body = await readBody(request);
      grants[index].expires_at = body.permanent ? null : expires(body.expires_in_minutes);
      return send(grants[index]);
    }
    if (subpath === "self-destruct" && method === "DELETE") {
      entry.self_destruct_at = null;
      return send(entry);
    }
    if (!subpath && method === "PATCH") {
      const body = await readBody(request);
      let nextPath = entry.path;
      if (body.name)
        nextPath = [...entry.path.split("/").slice(0, -1), validateName(body.name)].join("/");
      if (body.parent_id) {
        const parent = entries.get(body.parent_id);
        if (!parent || parent.type !== "folder") throw error("Choose an existing folder.");
        nextPath = `${parent.path}/${entry.name}`;
      }
      const existing = entryAt(nextPath);
      if (existing && existing.id !== entry.id)
        throw error("A file or folder with that name already exists.", 409);
      setPath(entry, nextPath);
      log(entry, "updated");
      return send(entry);
    }
    if (!subpath && method === "DELETE") {
      entry.deleted_at = new Date().toISOString();
      log(entry, "deleted");
      return send({ deleted: true });
    }
    if (!subpath && method === "GET") return send(entry);
    throw error("This action is not implemented by the local design fixture.", 405);
  } catch (failure) {
    send(
      { error: { message: failure.message || "Preview request failed." } },
      failure.status || 500,
    );
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Briefcase synthetic preview gateway: http://127.0.0.1:${server.address().port}`);
  console.log("Demo only. In-memory files. No production connections. Restart to reset.");
});
server.on("error", (failure) => {
  console.error(failure.message);
  process.exitCode = 1;
});
