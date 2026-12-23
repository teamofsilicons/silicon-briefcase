"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Folder, Info } from "lucide-react";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { SortableDataTable, type DataColumn } from "@teamofsilicons/silicon-ui/sortable-data-table";
import { directoryGroups } from "@/lib/briefcase/directory";
import { date, size, type Entry } from "@/lib/briefcase/types";
import { FileTile } from "./file-kind";
import styles from "./directory-view.module.css";

type DirectoryProps = {
  entries: Entry[];
  layout: "list" | "grid";
  more: boolean;
  onOpen: (entry: Entry) => void;
  onDetails: (entry: Entry) => void;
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

function Details({ entry, onDetails }: Pick<DirectoryProps, "onDetails"> & { entry: Entry }) {
  return (
    <Button variant="ghost" size="sm" className={styles.info} aria-label={`Details for ${entry.name}`} title="Details" onClick={() => onDetails(entry)}>
      <Info size={16} aria-hidden="true" />
    </Button>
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
        <FileTile entry={entry} />
        <FileName entry={entry} />
      </button>
    ) },
    { key: "modified", label: "Modified", sortable: true, numeric: false, width: 164,
      render: (_, { entry }) => <span className={styles.metadata}><Modified entry={entry} /></span> },
    { key: "size", label: "Size", sortable: true, numeric: true, width: 116,
      render: (_, { entry }) => <span className={styles.metadata}>{size(entry.size)}</span> },
    { key: "details", label: "Details", sortable: false, width: 82,
      render: (_, { entry }) => <Details entry={entry} onDetails={onDetails} /> },
  ];
  return <SortableDataTable rows={rows} columns={columns} rowKey={row => row.entry.id} caption="Files in this folder" />;
}

export function DirectoryView({ entries, layout, more, onOpen, onDetails }: DirectoryProps) {
  const { folders, files } = useMemo(() => directoryGroups(entries), [entries]);
  const [expanded, setExpanded] = useState(true);
  const collapsible = folders.length > 1 && files.length > 0;
  return (
    <div className={styles.directory} data-layout={layout}>
      {folders.length > 0 ? (
        <section aria-labelledby="folder-heading" className={styles.section}>
          <div className={styles.heading}>
            <h2 id="folder-heading">Folders <span>{folders.length}</span></h2>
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
                  <Folder size={layout === "grid" ? 24 : 20} strokeWidth={1.75} className={styles.folderIcon} aria-hidden="true" />
                  <span className={styles.text}>
                    <span className={styles.name} title={entry.name}>{entry.name}</span>
                    {layout === "grid" && entry.updated_at ? <span className={styles.note}><Modified entry={entry} /></span> : null}
                  </span>
                </button>
                <Details entry={entry} onDetails={onDetails} />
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
                    <FileTile entry={entry} large />
                    <FileName entry={entry} />
                    <span className={styles.note}>{size(entry.size)}{entry.updated_at ? <> · <Modified entry={entry} /></> : null}</span>
                  </button>
                  <Details entry={entry} onDetails={onDetails} />
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
