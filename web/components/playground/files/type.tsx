"use client";

/** The real files list in a few ways of setting its type. The first is the one in use. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { DirectoryView } from "@/components/briefcase/directory-view";
import { VIEWS } from "@/components/briefcase/file-browser";
import files from "@/components/briefcase/files.module.css";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { directoryGroups, systemFolder } from "@/lib/briefcase/directory";
import type { EntryPage } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import styles from "./type.module.css";

const TYPES = [
  { value: "now", label: "1 · One size, in use" },
  { value: "large", label: "2 · Larger names" },
  { value: "medium", label: "3 · Medium names" },
  { value: "fine", label: "4 · Fine details" },
  { value: "regular", label: "5 · All regular" },
];
const ENDINGS = [{ value: "same", label: "Same .png" }, { value: "grey", label: "Grey .png" }];
const PLACES = [{ value: "top", label: "My files" }, { value: "folder", label: "Folder" }, { value: "recent", label: "Recent" }];
const nothing = () => {};

export function TypeOptions({ accountUuid }: { accountUuid: string }) {
  const [type, setType] = useState("now");
  const [ending, setEnding] = useState("same");
  const [place, setPlace] = useState("top");
  const load = (query: Record<string, string>) => () => api.get<EntryPage>("/v1/entries", { query: { drive: "", ...query } });
  const top = useQuery({ queryKey: ["files", "playground", accountUuid], queryFn: load({ path: "" }) });
  const latest = useQuery({ queryKey: ["files", "playground", accountUuid, "recent"], queryFn: load({ filter: "last:100" }) });
  const folder = top.data?.items.find(entry => entry.type === "folder" && !systemFolder(entry));
  const inside = useQuery({ queryKey: ["files", "playground", accountUuid, folder?.path], queryFn: load({ path: folder?.path ?? "" }), enabled: !!folder });
  const recent = place === "recent";
  const groups = directoryGroups((place === "top" ? top : inside).data?.items ?? []);
  const entries = recent ? latest.data?.items ?? [] : [...groups.folders, ...groups.files];
  return (
    <div className={styles.stage} data-type={type} data-ending={ending}>
      <PageBar title={recent ? "Recent" : place === "top" ? "My files" : folder?.name ?? "Folder"} trail={place === "folder" ? [{ label: "My files", onClick: () => setPlace("top") }] : undefined} />
      <Page width="default" className={files.page}>
        <div className={files.toolbar}>
          <p className={files.lead}>{recent ? "The latest changes across your drive." : ""}</p>
          <SegmentedControl size="xs" label="View" value="list" onValueChange={nothing} className={files.view} options={VIEWS} />
        </div>
        <DirectoryView key={place} entries={entries} mode={recent ? "recent" : "files"} layout="list" label="Files" onAction={nothing} />
      </Page>
      <div className={styles.switcher}>
        <SegmentedControl size="xs" label="Type" value={type} onValueChange={setType} options={TYPES} />
        <SegmentedControl size="xs" label="File ending" value={ending} onValueChange={setEnding} options={ENDINGS} />
        <SegmentedControl size="xs" label="Place" value={place} onValueChange={setPlace} options={PLACES} />
      </div>
    </div>
  );
}
