/** Tighter versions of the lightbox's Share popover, with sample people. Development only. */
import { notFound } from "next/navigation";
import { ShareOptions } from "@/components/playground/files/share";
import { requireSession } from "@/lib/server/rsc";

export default async function SharePlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  await requireSession();
  return <ShareOptions />;
}
