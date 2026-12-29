"use client";

/** My files before the single list: folder tiles under their own heading, then a table of files. */

import { useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Eye, FolderOpen, Info, MoreHorizontal } from "lucide-react";
import { Folder } from "kubai-icons-react/duotone";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuRoot, DropdownMenuTrigger } from "@teamofsilicons/silicon-ui/dropdown-menu";
import { SortableDataTable, type DataColumn } from "@teamofsilicons/silicon-ui/sortable-data-table";
import { directoryGroups } from "@/lib/briefcase/directory";
import { date, size, type Entry } from "@/lib/briefcase/types";
import { FileIcon } from "@/components/briefcase/file-kind";
import styles from "./before.module.css";

type DirectoryProps = {
  entries: Entry[];
  layout: "list" | "grid";
  more: boolean;
  /** `opener` is the control to return focus to, when it is not the one that has focus. */
  onOpen: (entry: Entry, opener?: HTMLElement | null) => void;
  onDetails: (entry: Entry, opener?: HTMLElement | null) => void;
};

const shortDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

function Modified({ entry }: { entry: Entry }) {
  if (!entry.updated_at) return null;
  return <time dateTime={entry.updated_at} title={date(entry.updated_at)}>{shortDate.format(new Date(entry.updated_at))}</time>;
}

function FileName({ entry }: { entry: Entry }) {
  return (
    <span className={styles.text}>
      <span className={styles.name} title={entry.name}>{entry.name}</span>
      {entry.self_destruct_at ? <span className={styles.deadline}>Deletes {date(entry.self_destruct_at)}</span>
        : entry.origin_app_id ? <span className={styles.note}>Created by {entry.origin_app_id}</span> : null}
    </span>
  );
}

function Actions({ entry, onOpen, onDetails }: Pick<DirectoryProps, "onOpen" | "onDetails"> & { entry: Entry }) {
  const trigger = useRef<HTMLButtonElement>(null);
  // Details take focus when they open. Otherwise the closing menu would pull it back to its trigger.
  const chosen = useRef(false);
  const choose = (action: DirectoryProps["onOpen"]) => { chosen.current = true; action(entry, trigger.current); };
  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="ghost" size="sm" className={styles.actions} aria-label={`Actions for ${entry.name}`} title="Actions">
          <MoreHorizontal size={16} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={event => { if (chosen.current) event.preventDefault(); chosen.current = false; }}>
        <DropdownMenuItem icon={entry.type === "folder" ? <FolderOpen size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />} onSelect={() => choose(onOpen)}>{entry.type === "folder" ? "Open folder" : "Preview"}</DropdownMenuItem>
        <DropdownMenuItem icon={<Info size={16} aria-hidden="true" />} onSelect={() => choose(onDetails)}>View details</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

type FileRow = { entry: Entry; name: string; modified: number | null; size: number | null };

function FileList({ entries, onOpen, onDetails }: Pick<DirectoryProps, "entries" | "onOpen" | "onDetails">) {
  const rows = entries.map(entry => ({
    entry, name: entry.name, modified: entry.updated_at ? Date.parse(entry.updated_at) : null, size: entry.size,
  }));
  const columns: DataColumn<FileRow>[] = [
    { key: "name", label: "Name", sortable: true, render: (_, { entry }) => (
      <button type="button" className={styles.open} onClick={() => onOpen(entry)}>
        <FileIcon entry={entry} />
        <FileName entry={entry} />
      </button>
    ) },
    { key: "modified", label: "Modified", sortable: true, numeric: false, width: 164,
      render: (_, { entry }) => <span className={styles.metadata}><Modified entry={entry} /></span> },
    { key: "size", label: "Size", sortable: true, numeric: true, width: 116,
      render: (_, { entry }) => <span className={styles.metadata}>{size(entry.size)}</span> },
    { key: "details", label: "Actions", sortable: false, width: 82,
      render: (_, { entry }) => <Actions entry={entry} onOpen={onOpen} onDetails={onDetails} /> },
  ];
  return <SortableDataTable rows={rows} columns={columns} rowKey={row => row.entry.id} caption="Files in this folder" />;
}

export function DirectoryBefore({ entries, layout, more, onOpen, onDetails }: DirectoryProps) {
  const { folders, files } = useMemo(() => directoryGroups(entries), [entries]);
  const [expanded, setExpanded] = useState(true);
  const collapsible = folders.length > 1 && files.length > 0;
  return (
    <div className={styles.directory} data-layout={layout}>
      {folders.length > 0 ? (
        <section aria-labelledby="folder-heading" className={styles.section}>
          <div className={styles.heading}>
            <h2 id="folder-heading">{folders.length} {folders.length === 1 ? "folder" : "folders"}</h2>
            {collapsible ? (
              <Button variant="ghost" size="xs" aria-expanded={expanded} aria-controls="folder-list" onClick={() => setExpanded(!expanded)}>
                {expanded ? <>Collapse <ChevronUp size={14} aria-hidden="true" /></> : <>Expand <ChevronDown size={14} aria-hidden="true" /></>}
              </Button>
            ) : null}
          </div>
          <ul id="folder-list" className={styles.folders} hidden={collapsible && !expanded}>
            {folders.map(entry => (
              <li key={entry.id} className={styles.folder} data-sq="surface">
                <button type="button" className={styles.open} onClick={() => onOpen(entry)}>
                  <Folder size={layout === "grid" ? 24 : 20} color="var(--file-folder)" trigger="auto" className={styles.folderIcon} />
                  <span className={styles.text}>
                    <span className={styles.name} title={entry.name}>{entry.name}</span>
                    {layout === "grid" && entry.updated_at ? <span className={styles.note}><Modified entry={entry} /></span> : null}
                  </span>
                </button>
                <Actions entry={entry} onOpen={onOpen} onDetails={onDetails} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {files.length > 0 ? (
        <section aria-labelledby="file-heading" className={styles.section}>
          <div className={styles.heading}>
            <h2 id="file-heading">Files <span>{files.length}</span></h2>
            {more && layout === "list" ? <span className={styles.note}>Sorting applies to loaded files</span> : null}
          </div>
          {layout === "list" ? <FileList entries={files} onOpen={onOpen} onDetails={onDetails} /> : (
            <ul className={styles.cards}>
              {files.map(entry => (
                <li key={entry.id} data-sq="surface" className={styles.card}>
                  <button type="button" className={styles.cardOpen} onClick={() => onOpen(entry)}>
                    <FileIcon entry={entry} size="large" />
                    <FileName entry={entry} />
                    <span className={styles.note}>{size(entry.size)}{entry.updated_at ? <> · <Modified entry={entry} /></> : null}</span>
                  </button>
                  <Actions entry={entry} onOpen={onOpen} onDetails={onDetails} />
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
