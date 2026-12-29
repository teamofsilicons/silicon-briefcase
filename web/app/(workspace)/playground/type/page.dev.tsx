/** Type for the names in the files list, with this account's own files. Development only. */
import { TypeOptions } from "@/components/playground/files/type";
import { requireSession } from "@/lib/server/rsc";

export default async function TypePlayground() {
  const session = await requireSession();
  return <TypeOptions accountUuid={session.account.uuid} />;
}
