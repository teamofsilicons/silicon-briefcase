"use client";

/** The files list in its real frame, in versions. The first is the one in use. */
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { AddedBy, useAdders } from "@/components/briefcase/added-by";
import { useEntryName, usePlaces } from "@/components/briefcase/apps";
import { DirectoryView, Mark } from "@/components/briefcase/directory-view";
import { EntryMenu } from "@/components/briefcase/entry-actions";
import { VIEWS } from "@/components/briefcase/file-browser";
import files from "@/components/briefcase/files.module.css";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { directoryGroups, systemFolder } from "@/lib/briefcase/directory";
import { clearName, dayGroup, nameParts, saidDate } from "@/lib/briefcase/file-names";
import { date, size, type Entry, type EntryPage } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import styles from "./list.module.css";

const VERSIONS = [
  { value: "now", label: "1 · In use" },
  { value: "clear", label: "2 · Clear names" },
  { value: "lines", label: "3 · Two lines" },
  { value: "days", label: "4 · By day" },
];
const PLACES = [{ value: "recent", label: "Recent" }, { value: "folder", label: "In a folder" }];
const nothing = () => {};

/** The clear name, cut in the middle when there is no room. Screen readers and the tooltip get all of it. */
function Name({ entry }: { entry: Entry }) {
  const own = useEntryName(entry);
  const shown = entry.type === "file" ? clearName(own) : own;
  const [start, end] = nameParts(shown);
  return (
    <span className={styles.name} data-type={entry.type} title={own}>
      <span className="sr-only">{shown}</span>
      <span className={styles.start} aria-hidden="true">{start}</span>{end ? <span className={styles.end} aria-hidden="true">{end}</span> : null}
    </span>
  );
}

function Version({ entries, version, recent, now }: { entries: Entry[]; version: string; recent: boolean; now: Date }) {
  const adderOf = useAdders(entries);
  const named = usePlaces(entries.map(entry => entry.path));
  const lines = version === "lines", byDay = version === "days" && recent;
  // A column that says the same in every row says nothing.
  const adders = new Set(entries.map(entry => adderOf(entry)?.name));
  const showAdder = !lines && (recent || adders.size > 1);
  const place = (entry: Entry) => named(entry.path).slice(0, -1).join(" / ") || "My files";
  const columns = [recent && !lines ? "place" : "", showAdder ? "adder" : "", "date", "size"].filter(Boolean);
  const head: Record<string, string> = { place: "Location", adder: "Added by", date: "Modified", size: "Size" };
  const cell = (entry: Entry, column: string): ReactNode => {
    const adder = adderOf(entry);
    if (column === "place") return <span className={styles.cut} title={place(entry)}>{place(entry)}</span>;
    if (column === "adder") return adder ? <AddedBy adder={adder} /> : null;
    if (column === "date") return entry.updated_at && (entry.type === "file" || recent) ? <time dateTime={entry.updated_at} title={date(entry.updated_at)}>{saidDate(entry.updated_at, now, byDay)}</time> : null;
    return entry.type === "file" ? size(entry.size) : null;
  };
  const row = (entry: Entry) => {
    const adder = adderOf(entry)?.name;
    const under = [recent ? place(entry) : "", adder && !(recent && place(entry).endsWith(adder)) ? adder === "You" ? "Added by you" : `Added by ${adder}` : ""].filter(Boolean).join(" · ");
    return (
      <tr key={entry.id}>
        <td><button type="button" className={styles.open}><Mark entry={entry} /><span className={styles.text}><Name entry={entry} />{lines && under ? <span className={styles.under}>{under}</span> : null}</span></button></td>
        {columns.map(column => <td key={column} data-column={column}>{cell(entry, column)}</td>)}
        <td data-column="menu"><EntryMenu entry={entry} onAction={nothing} /></td>
      </tr>
    );
  };
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const group = byDay && entry.updated_at ? dayGroup(entry.updated_at, now) : "";
    groups.set(group, [...groups.get(group) ?? [], entry]);
  }
  return (
    <table className={styles.table} data-version={version}>
      <caption className="sr-only">Files</caption>
      <thead><tr><th scope="col">Name</th>{columns.map(column => <th scope="col" key={column} data-column={column}>{head[column]}</th>)}<th scope="col" data-column="menu"><span className="sr-only">Actions</span></th></tr></thead>
      {[...groups].map(([group, items]) => (
        <tbody key={group}>
          {group ? <tr className={styles.group}><th scope="rowgroup">{group}</th></tr> : null}
          {items.map(row)}
        </tbody>
      ))}
    </table>
  );
}

export function ListOptions({ accountUuid }: { accountUuid: string }) {
  const [version, setVersion] = useState("clear");
  const [place, setPlace] = useState("recent");
  const [now] = useState(() => new Date());
  const load = (query: Record<string, string>) => () => api.get<EntryPage>("/v1/entries", { query: { drive: "", ...query } });
  const latest = useQuery({ queryKey: ["files", "playground", accountUuid, "recent"], queryFn: load({ filter: "last:100" }) });
  const top = useQuery({ queryKey: ["files", "playground", accountUuid], queryFn: load({ path: "" }) });
  const folder = top.data?.items.find(entry => entry.type === "folder" && !systemFolder(entry));
  const inside = useQuery({ queryKey: ["files", "playground", accountUuid, folder?.path], queryFn: load({ path: folder?.path ?? "" }), enabled: !!folder });
  const recent = place === "recent";
  const groups = directoryGroups(inside.data?.items ?? []);
  const entries = recent ? latest.data?.items ?? [] : [...groups.folders, ...groups.files];
  return (
    <div className={styles.stage}>
      <PageBar title={recent ? "Recent" : folder?.name ?? "Folder"} trail={recent ? undefined : [{ label: "My files", onClick: () => setPlace("recent") }]} />
      <Page width="default" className={files.page}>
        <div className={files.toolbar}>
          <p className={files.lead}>{recent ? "The latest changes across your drive." : ""}</p>
          <SegmentedControl size="xs" label="View" value="list" onValueChange={nothing} className={files.view} options={VIEWS} />
        </div>
        {version === "now" ? <DirectoryView entries={entries} mode={recent ? "recent" : "files"} layout="list" label="Files" onAction={nothing} /> : <Version entries={entries} version={version} recent={recent} now={now} />}
      </Page>
      <div className={styles.switcher}>
        <SegmentedControl size="xs" label="Version" value={version} onValueChange={setVersion} options={VERSIONS} />
        <SegmentedControl size="xs" label="Place" value={place} onValueChange={setPlace} options={PLACES} />
      </div>
    </div>
  );
}
