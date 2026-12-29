/** Type for the names in the files list, with this account's own files. Development only. */
import { notFound } from "next/navigation";
import { TypeOptions } from "@/components/playground/files/type";
import { requireSession } from "@/lib/server/rsc";

export default async function TypePlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  const session = await requireSession();
  return <TypeOptions accountUuid={session.account.uuid} />;
}
