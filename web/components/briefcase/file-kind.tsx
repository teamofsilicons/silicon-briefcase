/** What kind of thing an entry is, and its icon: a picture, a video, a table… One set (Kubai, duotone). Kinds that belong
 *  together share a colour (styles/tokens.css, --file-*) and differ by shape. */
import { Archive, BookOpen, Braces, Calendar, Code, ContactBook, Database, Disc, File, FileText, FileVideo, Folder, Image, Layers, Mail, Music, Package, Presentation, StickyNote, Table, Terminal, Type } from "kubai-icons-react/duotone";
import { fileKind, type FileKind } from "@/lib/briefcase/file-kinds";
import type { Entry } from "@/lib/briefcase/types";
import styles from "./files.module.css";

type Kind = { label: string; icon: typeof File; color: string };

const KINDS: Record<FileKind, Kind> = {
  folder: { label: "Folder", icon: Folder, color: "var(--file-folder)" },
  image: { label: "Image", icon: Image, color: "var(--file-image)" },
  video: { label: "Video", icon: FileVideo, color: "var(--file-video)" },
  audio: { label: "Audio", icon: Music, color: "var(--file-audio)" },
  document: { label: "Document", icon: FileText, color: "var(--file-document)" },
  note: { label: "Text", icon: StickyNote, color: "var(--file-document)" },
  book: { label: "Book", icon: BookOpen, color: "var(--file-document)" },
  spreadsheet: { label: "Spreadsheet", icon: Table, color: "var(--file-spreadsheet)" },
  presentation: { label: "Presentation", icon: Presentation, color: "var(--file-presentation)" },
  code: { label: "Code", icon: Code, color: "var(--file-code)" },
  data: { label: "Data", icon: Braces, color: "var(--file-code)" },
  script: { label: "Script", icon: Terminal, color: "var(--file-code)" },
  database: { label: "Database", icon: Database, color: "var(--file-code)" },
  design: { label: "Design", icon: Layers, color: "var(--file-design)" },
  font: { label: "Font", icon: Type, color: "var(--file-design)" },
  archive: { label: "Archive", icon: Archive, color: "var(--file-archive)" },
  installer: { label: "Installer", icon: Package, color: "var(--file-archive)" },
  disc: { label: "Disc image", icon: Disc, color: "var(--file-archive)" },
  email: { label: "Email", icon: Mail, color: "var(--file-people)" },
  calendar: { label: "Calendar", icon: Calendar, color: "var(--file-people)" },
  contact: { label: "Contact", icon: ContactBook, color: "var(--file-people)" },
  file: { label: "File", icon: File, color: "var(--file-other)" },
};

export const kindOf = (entry: Pick<Entry, "type" | "name" | "content_type">) => KINDS[fileKind(entry)];

/** The kind's icon: 24px in a 28px box, 20px where it is `quiet`, or 36px in a 40px box when `large`, as folders are. */
export function FileIcon({ entry, size }: { entry: Pick<Entry, "type" | "name" | "content_type">; size?: "quiet" | "large" }) {
  const { icon: Icon, color } = kindOf(entry);
  return <span className={styles.fileIcon} data-size={size} aria-hidden="true"><Icon size={size === "large" ? 36 : size ? 20 : 24} color={color} trigger="auto" /></span>;
}
