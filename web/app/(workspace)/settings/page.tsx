import { Settings } from "@/components/briefcase/settings";
import { LoadFailed } from "@/components/foundation/feedback/load-failed";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { pageDrive } from "@/lib/briefcase/directory";
import { loadDrives } from "@/lib/server/drives";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ drive?: string }> }) {
  const [drives, params] = await Promise.all([loadDrives(), searchParams]);
  if (drives.error) return <>
    <PageBar title="Settings" />
    <Page><LoadFailed error={drives.error} what="your settings" /></Page>
  </>;
  const drive = pageDrive(drives.data.items, params.drive);
  return <Settings key={drive?.owner.uuid} chosen={drive} />;
}
