"use client";

/**
 * My Silicons (web/DESIGN.md): each Silicon with its photo and how much storage it uses, most first.
 * Other designs are at /playground/silicons in development.
 */
import { useQueries } from "@tanstack/react-query";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { SkeletonBlock } from "@/components/foundation/feedback/skeleton-block";
import { LinkItem, Section, Strong } from "@/components/foundation/page/rows";
import { briefcaseHref, siliconLine, siliconName } from "@/lib/briefcase/directory";
import { size, type Drive, type Usage } from "@/lib/briefcase/types";
import { api } from "@/lib/client/api";
import { usePhoto } from "@/lib/client/photo";
import styles from "./silicons.module.css";

export type SiliconUsage = { drive: Drive; name: string; usage?: Usage; pending: boolean };

/** Every Silicon's usage, most storage first once all are known, so rows never move one by one. */
export function useSiliconUsage(drives: Drive[]) {
  const results = useQueries({
    queries: drives.map(({ owner }) => ({
      queryKey: ["usage", owner.uuid],
      queryFn: () => api.get<Usage>("/v1/usage", { query: { drive: owner.uuid } }),
    })),
  });
  const silicons: SiliconUsage[] = drives.map((drive, index) => ({ drive, name: siliconName(drive), usage: results[index].data, pending: results[index].isPending }));
  const pending = silicons.some(silicon => silicon.pending);
  if (!pending) silicons.sort((a, b) => (b.usage?.storage.used_bytes ?? -1) - (a.usage?.storage.used_bytes ?? -1));
  return { silicons, pending, total: silicons.reduce((sum, silicon) => sum + (silicon.usage?.storage.used_bytes ?? 0), 0) };
}

export function SiliconPhoto({ silicon, size: photo = "md" }: { silicon: SiliconUsage; size?: "sm" | "md" | "lg" }) {
  return <Avatar name={silicon.name.replace(/^si:/, "")} src={usePhoto(silicon.drive.owner.pfp_url)} size={photo} aria-hidden="true" />;
}

/** The Silicons and what each one uses. There is no limit to show until one is decided. */
export function SiliconsList({ drives }: { drives: Drive[] }) {
  const { silicons } = useSiliconUsage(drives);
  return (
    <Section id="silicons" label="Silicons">
      {silicons.map(silicon => (
        <LinkItem key={silicon.drive.owner.uuid} href={briefcaseHref("/files", silicon.drive)} lead={<SiliconPhoto silicon={silicon} />} title={silicon.name} detail={siliconLine(silicon.drive)}
          end={silicon.pending ? <SkeletonBlock width="72px" height="14px" /> : <span className={styles.used}>{silicon.usage ? <><Strong>{size(silicon.usage.storage.used_bytes)}</Strong> used</> : "Storage unavailable"}</span>} />
      ))}
    </Section>
  );
}
