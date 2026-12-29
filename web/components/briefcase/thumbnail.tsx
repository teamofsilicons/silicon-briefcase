/* eslint-disable @next/next/no-img-element -- The picture is a small copy made in the browser. */
"use client";

/** What a file looks like, on its card in the grid: a picture, a video's first frame, or the first lines of a text. The
 *  service has no small copies, and every read of a file goes in its history. So a file is read once, when its card comes
 *  into view, made small here, and that copy is kept in this browser until the file changes or the sign-in ends. */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { fileKind } from "@/lib/briefcase/file-kinds";
import { contentUrl, type Entry } from "@/lib/briefcase/types";
import { keepPreview, keptPreview } from "@/lib/client/kept-previews";
import { FileIcon } from "./file-kind";
import { bounded } from "./preview";
import styles from "./thumbnail.module.css";

/** Twice the size of a card's picture, for sharp screens. */
const WIDTH = 640, HEIGHT = 400;
/** A bigger picture is not worth fetching for a card. */
const PICTURE_LIMIT = 15 * 1024 * 1024;
const TEXT_LIMIT = 2048;
const VIDEO_WAIT = 15_000;

type Look = "image" | "video" | "text";
/** `null` is a file that was read and has nothing to show, which is kept like the rest. A failed connection is not. */
type Small = { src: string; whole: boolean } | { text: string } | null;

function lookOf(entry: Entry): Look | null {
  if (entry.type === "folder" || entry.deleted_at || !entry.size) return null;
  const kind = fileKind(entry);
  if (kind === "image") return entry.size <= PICTURE_LIMIT ? "image" : null;
  if (kind === "video") return "video";
  if (["note", "code", "data", "script"].includes(kind) || /\.(csv|tsv|sql)$/i.test(entry.name)) return "text";
  return null;
}

/** Whether a file can show itself. Reading someone else's would say in its history that you opened it, so those do not. */
export const canShow = (entry: Entry, you: string | undefined) => !!you && entry.org_id === you && lookOf(entry) !== null;

/** Three at a time, so that a full folder never holds up a file you open. */
let running = 0;
const waiting: (() => void)[] = [];
async function inTurn<T>(work: () => Promise<T>) {
  if (running >= 3) await new Promise<void>(resolve => waiting.push(resolve)); else running++;
  try { return await work(); } finally { const next = waiting.shift(); if (next) next(); else running--; }
}

function shrink(source: CanvasImageSource, width: number, height: number): Small {
  if (!width || !height) return null;
  // Something small, or very long, is shown whole. The rest fill the card, from the top, where a page or a face starts.
  const whole = width < WIDTH / 2 || height < HEIGHT / 2 || width > height * 4;
  const scale = Math.min(1, whole ? Math.min(WIDTH / width, HEIGHT / height) : Math.max(WIDTH / width, HEIGHT / height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(Math.min(WIDTH, width * scale)));
  canvas.height = Math.max(1, Math.round(Math.min(HEIGHT, height * scale)));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot draw the picture.");
  context.imageSmoothingQuality = "high";
  context.drawImage(source, (canvas.width - width * scale) / 2, 0, width * scale, height * scale);
  const src = canvas.toDataURL("image/webp", 0.82);
  canvas.width = canvas.height = 0;
  return { src, whole };
}

async function picture(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`The picture could not be read (${response.status}).`);
  const file = await response.blob();
  // A big screenshot takes 20 MB or more once it is drawn. A bitmap gives that back at once; an <img> keeps it for as long
  // as the browser likes, which for a full folder came to most of a gigabyte. Only a drawing (SVG) needs the <img>.
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (bitmap) try { return shrink(bitmap, bitmap.width, bitmap.height); } finally { bitmap.close(); }
  if (!file.type.startsWith("image/svg")) return null;
  const address = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = address;
    const drawn = await image.decode().then(() => true, () => false);
    return drawn ? shrink(image, image.naturalWidth, image.naturalHeight) : null;
  } finally { URL.revokeObjectURL(address); }
}

async function frame(url: string, signal: AbortSignal) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    const drawn = await new Promise<boolean>((resolve, reject) => {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(VIDEO_WAIT)]);
      stop.addEventListener("abort", () => reject(new Error("The video took too long to show.")), { once: true });
      video.addEventListener("error", () => resolve(false), { once: true });
      video.addEventListener("loadeddata", () => resolve(true), { once: true });
      video.src = url;
    });
    return drawn ? shrink(video, video.videoWidth, video.videoHeight) : null;
  } finally { video.removeAttribute("src"); video.load(); }
}

async function words(url: string, signal: AbortSignal): Promise<Small> {
  const text = new TextDecoder().decode(await bounded(url, TEXT_LIMIT, signal)).trim();
  return !text || text.includes("\u0000") ? null : { text };
}

export function Thumbnail({ entry, you }: { entry: Entry; you: string | undefined }) {
  const box = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  const look = canShow(entry, you) ? lookOf(entry) : null;
  useEffect(() => {
    if (!look || seen || !box.current) return;
    const observer = new IntersectionObserver(found => { if (found.some(item => item.isIntersecting)) setSeen(true); });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [look, seen]);
  const small = useQuery({
    queryKey: ["thumbnail", entry.id, entry.updated_at, entry.size], enabled: seen && !!look,
    staleTime: Infinity, gcTime: Infinity, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    // The first read is let finish when its card goes away, so that it is not read, and written down, twice.
    queryFn: async () => {
      const version = `${entry.updated_at}/${entry.size}`;
      const kept = await keptPreview<Small>(entry.org_id, entry.id, version);
      if (kept) return kept.value;
      return inTurn(async () => {
        const url = contentUrl(entry.id), signal = AbortSignal.timeout(60_000);
        const made = await (look === "video" ? frame(url, signal) : look === "text" ? words(url, signal) : picture(url, signal));
        keepPreview(entry.org_id, entry.id, version, made);
        return made;
      });
    },
  });
  const shown = small.data;
  return (
    <span ref={box} className={styles.box} data-look={shown ? look : undefined} aria-hidden="true">
      {shown ? "text" in shown ? <span className={styles.text}>{shown.text}</span> : <img src={shown.src} alt="" data-whole={shown.whole ? "" : undefined} />
        : !look || shown === null || small.isError ? <FileIcon entry={entry} size="large" /> : null}
      {shown && look === "video" ? <span className={styles.play}><Play size={14} fill="currentColor" strokeWidth={0} /></span> : null}
    </span>
  );
}
