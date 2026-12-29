/** Ways of opening a file, with this account's own files. Development only. */
import { notFound } from "next/navigation";
import { DetailsOptions } from "@/components/playground/files/details";
import { requireSession } from "@/lib/server/rsc";

export default async function DetailsPlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  const session = await requireSession();
  return <DetailsOptions accountUuid={session.account.uuid} />;
}
