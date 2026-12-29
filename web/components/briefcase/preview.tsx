/* eslint-disable @next/next/no-img-element -- File previews stream from the authenticated BFF without a shared image cache. */
"use client";
import { useQuery } from "@tanstack/react-query";
import { File, Folder } from "lucide-react";
import { api } from "@/lib/client/api";
import { useDirectTransfers } from "@/lib/client/upload";
import { contentUrl, directUrl, entryUrl, message, size, type Entry } from "@/lib/briefcase/types";
import { officePreview, sandboxDocument } from "@/lib/briefcase/office-preview";
import { highlight } from "@/lib/highlight";
import styles from "./preview.module.css";

const TEXT_LIMIT = 256 * 1024;
const OFFICE_LIMIT = 10 * 1024 * 1024;
/** A bounded reader also handles a server that ignores Range. */
export async function bounded(url: string, limit: number, signal: AbortSignal) {
  const response = await fetch(url, { headers: { Range: `bytes=0-${limit - 1}` }, signal });
  if (!response.ok) throw new Error(`We can’t show this file. Download it to open it.`);
  const reader = response.body?.getReader(); if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = []; let length = 0;
  try { while (length < limit) { const { done, value } = await reader.read(); if (done) break; const chunk = value.slice(0,limit - length); chunks.push(chunk); length += chunk.length; } }
  finally { await reader.cancel(); }
  const output = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}
/** `fill`: the preview takes all the room its parent gives (a file's Preview tab), the file scaled to fit inside it. */
export function Preview({ entry, publicContentUrl, fill = false }: { entry: Entry; publicContentUrl?: string; fill?: boolean }) {
  const url = publicContentUrl || contentUrl(entry.id);
  const media = directUrl(url, useDirectTransfers());
  const extension = entry.name.split(".").pop()?.toLowerCase() || "";
  const office = ["docx","xlsx","xlsm","pptx","odt","ods","odp"].includes(extension);
  const text = entry.render === "code" || ["txt","md","markdown","csv","tsv","rst","tex","rtf","json","xml","log"].includes(extension);
  const preview = useQuery({ queryKey: ["preview", entry.id, entry.updated_at, publicContentUrl], enabled: entry.type === "file" && (office || text), queryFn: async ({ signal }) => {
    if (office && (entry.size ?? 0) > OFFICE_LIMIT) throw new Error("This file is too big to show here. Download it to open it.");
    const bytes = await bounded(url, office ? OFFICE_LIMIT : TEXT_LIMIT, signal);
    return office ? { html: sandboxDocument(officePreview(bytes,extension)), text: "" } : { html: "", text: new TextDecoder().decode(bytes) };
  } });
  const archive = useQuery({ queryKey: ["archive", entry.id], enabled: entry.render === "archive" && !publicContentUrl, queryFn: () => api.get<{ entries: { path: string; size: number | null; kind: string }[]; truncated: boolean }>(entryUrl(entry.id,"/archive")) });
  // What is shown: a picture, film or sound; words on a sheet; or nothing that can be shown.
  const look = ["image", "video", "audio"].includes(entry.render ?? "") ? "media" : extension === "pdf" || office || text || (entry.render === "archive" && !publicContentUrl) ? "sheet" : "none";
  if (entry.type === "folder") return <div data-sq="surface" className={styles.preview} data-fill={fill ? "" : undefined}><div className={styles.placeholder}><Folder size={32} strokeWidth={1.5} aria-hidden="true" /><p>Open this folder to see what’s inside.</p></div></div>;
  return <><div data-sq="surface" data-look={look} className={styles.preview} data-fill={fill ? "" : undefined}>
    {entry.render === "image" ? <img src={media} alt={entry.name} /> : entry.render === "video" ? <video src={media} controls preload="metadata" /> : entry.render === "audio" ? <audio src={media} controls preload="metadata" /> : extension === "pdf" ? <iframe title={`Preview of ${entry.name}`} src={url} sandbox="allow-same-origin" /> : office ? preview.data ? <iframe title={`Preview of ${entry.name}`} srcDoc={preview.data.html} sandbox="" /> : <p role="status" className={styles.status}>{preview.error ? message(preview.error) : "Opening…"}</p> : text ? preview.data ? <pre><code>{highlight(preview.data.text, extension).map((token,index) => <span key={index} style={{ color: token.k === "comment" ? "var(--text-muted)" : token.k === "string" ? "var(--success)" : token.k === "keyword" ? "var(--accent-ink)" : undefined }}>{token.v}</span>)}</code></pre> : <p role="status" className={styles.status}>{preview.error ? message(preview.error) : "Opening…"}</p> : entry.render === "archive" && !publicContentUrl ? archive.data ? <table className={styles.table}><thead><tr><th>What’s inside</th><th>Size</th></tr></thead><tbody>{archive.data.entries.map((item,index) => <tr key={index}><td>{item.path}</td><td>{size(item.size)}</td></tr>)}</tbody></table> : <p className={styles.status}>{archive.error ? message(archive.error) : "Opening…"}</p> : <div className={styles.placeholder}><File size={32} strokeWidth={1.5} aria-hidden="true" /><p>We can’t show this kind of file. Download it to open it.</p></div>}
  </div>{office && preview.data && <p className={styles.muted}>This is a simple view. Download the file to see everything.</p>}{text && (entry.size ?? 0) > TEXT_LIMIT && <p className={styles.muted}>This is only the start. Download the file to see all of it.</p>}{archive.data?.truncated && <p className={styles.muted}>There’s more inside than we can show here.</p>}</>;
}
