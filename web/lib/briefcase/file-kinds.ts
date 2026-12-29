import type { Entry } from "./types";

/** The kinds of file Briefcase tells apart. A name's ending decides, because the type a browser sends is often missing or
 *  wrong (`.ts` is sent as a video); that type is for names without a known ending. */
const ENDINGS = {
  image: "png jpg jpeg gif webp avif heic heif svg bmp tif tiff ico",
  video: "mp4 m4v mov webm mkv avi",
  audio: "mp3 m4a wav ogg oga opus flac aac weba",
  document: "pdf doc docx odt rtf pages",
  note: "txt md markdown log",
  book: "epub mobi azw3",
  spreadsheet: "csv tsv xls xlsx ods numbers",
  presentation: "ppt pptx odp key",
  code: "js mjs cjs ts tsx jsx py rs go rb java kt swift c h cpp cs php html css",
  data: "json jsonl yaml yml toml xml",
  script: "sh bash zsh ps1 bat",
  database: "sql db sqlite sqlite3",
  design: "fig sketch psd ai xd",
  font: "ttf otf woff woff2",
  archive: "zip tar gz tgz zst 7z rar bz2 xz",
  installer: "dmg pkg exe msi apk deb rpm",
  disc: "iso img",
  email: "eml msg",
  calendar: "ics",
  contact: "vcf",
} as const;

export type FileKind = keyof typeof ENDINGS | "folder" | "file";

const KIND_OF = new Map(Object.entries(ENDINGS).flatMap(([kind, endings]) => endings.split(" ").map(ending => [ending, kind as FileKind] as const)));

export function fileKind(entry: Pick<Entry, "type" | "name" | "content_type">): FileKind {
  if (entry.type === "folder") return "folder";
  const named = KIND_OF.get(entry.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? "");
  if (named) return named;
  const type = entry.content_type ?? "";
  const sent = (["image", "video", "audio", "font"] as const).find(kind => type.startsWith(`${kind}/`));
  if (sent) return sent;
  if (type === "application/pdf") return "document";
  return type.startsWith("text/") ? "note" : "file";
}
