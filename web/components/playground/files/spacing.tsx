"use client";

/** My files in its real frame, with the space around its title, filters and list to compare. The first is the one in use. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { Button } from "@teamofsilicons/silicon-ui/button";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { DirectoryView } from "@/components/briefcase/directory-view";
import { VIEWS } from "@/components/briefcase/file-browser";
import { FilterMenu, Filters } from "@/components/briefcase/file-filters";
import files from "@/components/briefcase/files.module.css";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { directoryGroups } from "@/lib/briefcase/directory";
import { fileFields } from "@/lib/briefcase/file-filters";
import type { EntryPage } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import styles from "./spacing.module.css";

const SPACING = [
  { value: "grouped", label: "1 · Grouped, in use" },
  { value: "before", label: "2 · Before" },
  { value: "roomy", label: "3 · Roomy" },
  { value: "beside", label: "4 · View by title" },
];
const PLACES = [{ value: "top", label: "My files" }, { value: "folder", label: "In a folder" }];
const nothing = () => {};

export function SpacingOptions({ accountUuid }: { accountUuid: string }) {
  const [spacing, setSpacing] = useState("grouped");
  const [place, setPlace] = useState("top");
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const found = useQuery({ queryKey: ["files", "playground", accountUuid], queryFn: () => api.get<EntryPage>("/v1/entries", { query: { drive: "", path: "" } }) });
  const groups = directoryGroups(found.data?.items ?? []);
  const view = <SegmentedControl size="xs" label="View" value={layout} onValueChange={value => setLayout(value === "grid" ? "grid" : "list")} className={files.view} options={VIEWS} />;
  const inFolder = place === "folder";
  const beside = spacing === "beside";
  return (
    <div className={styles.stage} data-spacing={spacing}>
      <PageBar title={inFolder ? "Contracts" : "My files"} trail={inFolder ? [{ label: "My files", onClick: () => setPlace("top") }] : undefined}
        actions={inFolder || beside ? <div className={`${files.barActions} ${files.toolbar}`}>
          {inFolder ? <Button variant="ghost" size="sm" onClick={nothing}><Info size={16} strokeWidth={2} aria-hidden="true" />Details</Button> : null}
          {beside ? view : null}
        </div> : undefined} />
      <Page width="default" className={files.page}>
        <div className={files.toolbar}>
          <Filters label="Drive filters" active={false} onClear={nothing}>{fileFields.map(field => <FilterMenu key={field.id} label={field.label} any={`Any ${field.label.toLowerCase()}`} value="" options={field.options} onChange={nothing} />)}</Filters>
          {beside ? null : view}
        </div>
        <DirectoryView entries={[...groups.folders, ...groups.files]} layout={layout} label="Files" onAction={nothing} />
      </Page>
      <div className={styles.switcher}>
        <SegmentedControl size="xs" label="Spacing" value={spacing} onValueChange={setSpacing} options={SPACING} />
        <SegmentedControl size="xs" label="Place" value={place} onValueChange={setPlace} options={PLACES} />
      </div>
    </div>
  );
}
