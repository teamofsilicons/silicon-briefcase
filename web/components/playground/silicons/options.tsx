"use client";

/** Designs for My Silicons to compare. The first is the one in use. */
import { useState, type CSSProperties } from "react";
import Link from "next/link";
import { Progress } from "@teamofsilicons/silicon-ui/progress";
import SegmentedControl from "@teamofsilicons/silicon-ui/segmented-control";
import { SortableDataTable, type DataColumn } from "@teamofsilicons/silicon-ui/sortable-data-table";
import { SiliconPhoto, SiliconsList, useSiliconUsage, type SiliconUsage } from "@/components/briefcase/silicons";
import { SkeletonBlock } from "@/components/foundation/feedback/skeleton-block";
import { ColumnRow, Columns, LinkItem, Section } from "@/components/foundation/page/rows";
import { briefcaseHref, siliconLine } from "@/lib/briefcase/directory";
import { size, type Drive } from "@/lib/briefcase/types";
import styles from "./options.module.css";

/** The first four take Silicon UI's series colours, the rest one grey. */
const colour = (index: number) => ({ "--series": index < 4 ? `var(--series-${index + 1})` : "var(--neutral-6)" }) as CSSProperties;

/** "14.6 MB of 15 GB". */
function StorageLine({ silicon }: { silicon: SiliconUsage }) {
  if (silicon.pending) return <SkeletonBlock width="96px" height="14px" />;
  if (!silicon.usage) return <span className={styles.limit}>Storage unavailable</span>;
  const { used_bytes, limit_bytes } = silicon.usage.storage;
  return <span className={styles.storage}>{size(used_bytes)} <span className={styles.limit}>of {size(limit_bytes)}</span></span>;
}

/** In use until the limit came off: columns, over a bar of how full each one is. */
function Bars({ drives }: { drives: Drive[] }) {
  const { silicons } = useSiliconUsage(drives);
  return (
    <Columns label="Silicons" heads={["Name", "ID", "Storage"]}>
      {silicons.map(silicon => (
        <ColumnRow key={silicon.drive.owner.uuid} href={briefcaseHref("/files", silicon.drive)} lead={<SiliconPhoto silicon={silicon} size="sm" />} title={silicon.name} id={siliconLine(silicon.drive)}
          end={<span className={styles.usage}>
            <StorageLine silicon={silicon} />
            {silicon.usage ? <span aria-hidden="true"><Progress value={silicon.usage.storage.used_bytes} max={silicon.usage.storage.limit_bytes || 1} /></span> : null}
          </span>}
        />
      ))}
    </Columns>
  );
}

/** One bar of who uses what, over the list. */
function Shares({ drives }: { drives: Drive[] }) {
  const { silicons, pending, total } = useSiliconUsage(drives);
  return (
    <>
      <section className={styles.total} aria-label="Storage used">
        {pending ? <SkeletonBlock width="160px" height="28px" /> : <p className={styles.sum}>{size(total)} <span>used by your Silicons</span></p>}
        <div className={styles.bar} aria-hidden="true">
          {pending ? null : silicons.map((silicon, index) => silicon.usage?.storage.used_bytes
            ? <span key={silicon.drive.owner.uuid} style={{ ...colour(index), flexGrow: silicon.usage.storage.used_bytes / total }} /> : null)}
        </div>
      </section>
      <Section id="shares" title="Silicons" count={silicons.length}>
        {silicons.map((silicon, index) => <LinkItem key={silicon.drive.owner.uuid} href={briefcaseHref("/files", silicon.drive)} lead={<SiliconPhoto silicon={silicon} />} title={silicon.name} detail={siliconLine(silicon.drive)}
          end={<>{!pending && silicon.usage?.storage.used_bytes ? <span className={styles.dot} style={colour(index)} aria-hidden="true" /> : null}<StorageLine silicon={silicon} /></>} />)}
      </Section>
    </>
  );
}

function PlainList({ drives }: { drives: Drive[] }) {
  const { silicons } = useSiliconUsage(drives);
  return (
    <Section id="plain" title="Silicons" count={silicons.length}>
      {silicons.map(silicon => <LinkItem key={silicon.drive.owner.uuid} href={briefcaseHref("/files", silicon.drive)} lead={<SiliconPhoto silicon={silicon} />} title={silicon.name} detail={siliconLine(silicon.drive)} end={<StorageLine silicon={silicon} />} />)}
    </Section>
  );
}

function Cards({ drives }: { drives: Drive[] }) {
  const { silicons } = useSiliconUsage(drives);
  return (
    <ul role="list" className={styles.cards}>
      {silicons.map(silicon => (
        <li key={silicon.drive.owner.uuid}>
          <Link href={briefcaseHref("/files", silicon.drive)} data-sq="surface" className={styles.card}>
            <SiliconPhoto silicon={silicon} size="lg" />
            <span className={styles.name}>{silicon.name}</span>
            <span className={styles.id}>{siliconLine(silicon.drive) ?? "\u00a0"}</span>
            <Progress value={silicon.usage?.storage.used_bytes ?? 0} max={silicon.usage?.storage.limit_bytes || 1} aria-label={`${silicon.name}, storage used`} />
            <StorageLine silicon={silicon} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

type TableRow = { silicon: SiliconUsage; name: string; storage: number; share: number; uploads: number };

function Table({ drives }: { drives: Drive[] }) {
  const { silicons, total } = useSiliconUsage(drives);
  const rows = silicons.map(silicon => {
    const storage = silicon.usage?.storage.used_bytes ?? 0;
    return { silicon, name: silicon.name, storage, share: total ? storage / total : 0, uploads: silicon.usage?.daily_uploads.used_bytes ?? 0 };
  });
  const columns: DataColumn<TableRow>[] = [
    { key: "name", label: "Silicon", sortable: true, render: (_, { silicon }) => <Link href={briefcaseHref("/files", silicon.drive)} className={styles.person}><SiliconPhoto silicon={silicon} size="sm" />{silicon.name}</Link> },
    { key: "storage", label: "Storage", sortable: true, numeric: true, width: 120, render: (_, row) => size(row.storage) },
    { key: "share", label: "Share", sortable: true, numeric: true, width: 96, render: (_, row) => row.share > 0 && row.share < 0.01 ? "<1%" : `${Math.round(row.share * 100)}%` },
    { key: "uploads", label: "Uploaded today", sortable: true, numeric: true, width: 148, render: (_, row) => size(row.uploads) },
  ];
  return <SortableDataTable rows={rows} columns={columns} rowKey={row => row.silicon.drive.owner.uuid} caption="Your Silicons’ storage" defaultSort={{ key: "storage", direction: "desc" }} />;
}

const DESIGNS = [
  { value: "rows", label: "1 · Rows, in use", Design: SiliconsList },
  { value: "shares", label: "2 · Shares", Design: Shares },
  { value: "list", label: "3 · Plain list", Design: PlainList },
  { value: "cards", label: "4 · Cards", Design: Cards },
  { value: "table", label: "5 · Table", Design: Table },
  { value: "bars", label: "6 · Bars", Design: Bars },
];

export function SiliconOptions({ drives }: { drives: Drive[] }) {
  const [shown, setShown] = useState("rows");
  const { Design } = DESIGNS.find(design => design.value === shown)!;
  return (
    <div className={styles.options}>
      <SegmentedControl size="sm" label="Design" value={shown} onValueChange={setShown} options={DESIGNS.map(({ value, label }) => ({ value, label }))} />
      <div><Design drives={drives} /></div>
    </div>
  );
}
