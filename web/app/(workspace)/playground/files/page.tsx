/** Layouts for My files, with this account's own files. Development only. */
import { notFound } from "next/navigation";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { FilesOptions } from "@/components/playground/files/options";
import { requireSession } from "@/lib/server/rsc";

export default async function FilesPlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  const session = await requireSession();
  return <><PageBar title="My files, layouts" /><Page width="default"><FilesOptions accountUuid={session.account.uuid} /></Page></>;
}
