import { FileBrowser } from "@/components/briefcase/file-browser";
import { requireSession, tryApiFetch } from "@/lib/server/rsc";
import type { Entry } from "@/lib/briefcase/types";
export default async function FilesPage({ searchParams }: { searchParams: Promise<{ entry?: string }> }) {
  const params = await searchParams;
  const session = await requireSession();
  const entry = params.entry ? await tryApiFetch<Entry>(`/v1/entries/${encodeURIComponent(params.entry)}`) : null;
  return <FileBrowser mode="files" accountUuid={session.account.uuid} initialEntry={entry?.data ?? undefined} entryError={entry?.error} />;
}
