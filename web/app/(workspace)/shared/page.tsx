import { FileBrowser } from "@/components/briefcase/file-browser";
import { SiliconShared } from "@/components/briefcase/silicon-pages";
import { pageSilicon } from "@/lib/briefcase/directory";
import { loadDrives } from "@/lib/server/drives";
import { requireSession, tryApiFetch } from "@/lib/server/rsc";
import type { Entry } from "@/lib/briefcase/types";
export default async function FilesPage({ searchParams }: { searchParams: Promise<{ drive?: string; entry?: string; from?: string; contacts?: string; min_trust?: string }> }) {
  const params = await searchParams;
  const session = await requireSession();
  const silicon = params.drive ? pageSilicon((await loadDrives()).data?.items, params.drive) : undefined;
  if (silicon) return <SiliconShared key={silicon.owner.uuid} drive={silicon} />;
  const entry = params.entry ? await tryApiFetch<Entry>(`/v1/entries/${encodeURIComponent(params.entry)}`) : null;
  return <FileBrowser mode="shared" sharedFrom={params.from} sharedContacts={params.contacts} sharedTrust={params.min_trust} accountUuid={session.account.uuid} initialEntry={entry?.data ?? undefined} />;
}
