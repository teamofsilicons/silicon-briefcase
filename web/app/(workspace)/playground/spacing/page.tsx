/** Spacing around My files' title, filters and list, with this account's own files. Development only. */
import { notFound } from "next/navigation";
import { SpacingOptions } from "@/components/playground/files/spacing";
import { requireSession } from "@/lib/server/rsc";

export default async function SpacingPlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  const session = await requireSession();
  return <SpacingOptions accountUuid={session.account.uuid} />;
}
