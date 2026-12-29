/** Tighter versions of the lightbox's Share popover, with sample people. Development only. */
import { ShareOptions } from "@/components/playground/files/share";
import { requireSession } from "@/lib/server/rsc";

export default async function SharePlayground() {
  await requireSession();
  return <ShareOptions />;
}
