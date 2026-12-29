"use client";

/** Layouts for My files to compare, in List and Grid. The first is the one in use. Opening a file does nothing here. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { Cards, DirectoryView } from "@/components/briefcase/directory-view";
import { fileFields } from "@/lib/briefcase/file-filters";
import { directoryGroups } from "@/lib/briefcase/directory";
import type { EntryPage } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import { DirectoryBefore } from "./before";
import bar from "@/components/briefcase/files.module.css";
import { VIEWS } from "@/components/briefcase/file-browser";
import { FilterMenu, Filters } from "@/components/briefcase/file-filters";
import styles from "./options.module.css";

const LAYOUTS = [
  { value: "open", label: "1 · Open list, in use" },
  { value: "one", label: "2 · Boxed list" },
  { value: "before", label: "3 · Before" },
];
/** Ways to set a folder's name. */
const NAMES = [
  { value: "folders", label: "Medium folders, in use" },
  { value: "medium", label: "All medium" },
  { value: "regular", label: "All regular" },
  { value: "display", label: "Allo folders" },
  { value: "small", label: "Small medium" },
];
/** Folders in the grid. */
const FOLDERS = [
  { value: "tiles", label: "Folder tiles, in use" },
  { value: "cards", label: "Same card as files" },
];
const nothing = () => {};

export function FilesOptions({ accountUuid }: { accountUuid: string }) {
  const [shown, setShown] = useState("open");
  const [name, setName] = useState("folders");
  const [folders, setFolders] = useState("tiles");
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const files = useQuery({ queryKey: ["files", "playground", accountUuid], queryFn: () => api.get<EntryPage>("/v1/entries", { query: { drive: "", path: "" } }) });
  const entries = files.data?.items ?? [];
  const groups = directoryGroups(entries);
  const filters = <Filters label="Drive filters" active={false} onClear={nothing}>{fileFields.map(field => <FilterMenu key={field.id} label={field.label} any={`Any ${field.label.toLowerCase()}`} value="" options={field.options} onChange={nothing} />)}</Filters>;
  const view = <SegmentedControl size="xs" label="View" value={layout} onValueChange={value => setLayout(value === "grid" ? "grid" : "list")} className={bar.view} options={VIEWS} />;
  return (
    <div className={styles.options}>
      <SegmentedControl size="sm" label="Layout" value={shown} onValueChange={setShown} options={LAYOUTS} />
      {shown === "before" ? (
        <div className={styles.before}><div>{view}</div>{filters}<DirectoryBefore entries={entries} layout={layout} more={false} onOpen={nothing} onDetails={nothing} /></div>
      ) : (
        <div className={shown === "open" ? styles.open : styles.one} data-names={name}>
          <SegmentedControl size="xs" label="Folder names" value={name} onValueChange={setName} options={NAMES} />
          {layout === "grid" ? <SegmentedControl size="xs" label="Folders in the grid" value={folders} onValueChange={setFolders} options={FOLDERS} /> : null}
          <div className={bar.toolbar}>{filters}{view}</div>
          {layout === "grid" && folders === "cards" ? <Cards entries={[...groups.folders, ...groups.files]} label="Files" onAction={nothing} />
            : <DirectoryView entries={[...groups.folders, ...groups.files]} layout={layout} label="Files" onAction={nothing} />}
        </div>
      )}
    </div>
  );
}
