/** Designs for My Silicons, with this account's own Silicons and storage. Development only. */
import { notFound } from "next/navigation";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { SiliconOptions } from "@/components/playground/silicons/options";
import { loadDrives } from "@/lib/server/drives";

export default async function SiliconsPlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  const drives = (await loadDrives()).data?.items.filter(item => item.relation === "custodial") ?? [];
  return <><PageBar title="My Silicons, designs" /><Page><SiliconOptions drives={drives} /></Page></>;
}
