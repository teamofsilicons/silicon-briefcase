/** Ways for the bell to tell you something, with sample people and files. Development only. */
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { NotificationOptions } from "@/components/playground/notifications/options";
import { requireSession } from "@/lib/server/rsc";

export default async function NotificationsPlayground() {
  await requireSession();
  return <><PageBar title="Notifications, designs" /><Page width="default"><NotificationOptions /></Page></>;
}
