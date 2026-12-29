/** Versions of the files list, with this account's own files. Development only. */
import { ListOptions } from "@/components/playground/files/list";
import { requireSession } from "@/lib/server/rsc";

export default async function ListPlayground() {
  const session = await requireSession();
  return <ListOptions accountUuid={session.account.uuid} />;
}
