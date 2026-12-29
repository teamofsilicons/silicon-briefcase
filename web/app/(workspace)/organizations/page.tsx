import { OrganizationsHome } from "@/components/briefcase/organizations";
import { SiliconOrganizations } from "@/components/briefcase/silicon-pages";
import { pageSilicon } from "@/lib/briefcase/directory";
import { loadDrives } from "@/lib/server/drives";
import { requireSession } from "@/lib/server/rsc";

export default async function OrganizationsPage({ searchParams }: { searchParams: Promise<{ drive?: string }> }) {
  await requireSession();
  const { drive } = await searchParams;
  const silicon = drive ? pageSilicon((await loadDrives()).data?.items, drive) : undefined;
  return silicon ? <SiliconOrganizations key={silicon.owner.uuid} drive={silicon} /> : <OrganizationsHome />;
}
