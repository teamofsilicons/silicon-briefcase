/** My Silicons: the Silicons this account looks after, and how much of Briefcase each one uses. */
import siliconArt from "@/components/briefcase/art/silicon.webp";
import { SiliconsList } from "@/components/briefcase/silicons";
import { LoadFailed } from "@/components/foundation/feedback/load-failed";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { Start } from "@/components/foundation/page/start";
import { loadDrives } from "@/lib/server/drives";

export default async function SiliconsPage() {
  const result = await loadDrives();
  const drives = result.data?.items.filter(item => item.relation === "custodial") ?? [];
  return <>
    <PageBar title="My Silicons" />
    <Page>
      {result.error ? <LoadFailed error={result.error} what="your Silicons" />
        : drives.length ? <SiliconsList drives={drives} />
        : <Start as="empty" image={siliconArt} title="No Silicons yet" description="When your Silicons use Briefcase, you’ll see them here." />}
    </Page>
  </>;
}
