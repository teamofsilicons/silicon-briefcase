/** Ways to lay out what the bell opens, all open side by side. Development only. */
import { notFound } from "next/navigation";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { PanelOptions } from "@/components/playground/notifications-panel/options";
import { requireSession } from "@/lib/server/rsc";

export default async function NotificationsPanelPlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  await requireSession();
  return <><PageBar title="Notifications panel, designs" /><Page width="default"><PanelOptions /></Page></>;
}
