/** How light the sidebar can get: its words, icons and parts, side by side. Development only. */
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { SidebarTypeOptions } from "@/components/playground/sidebar-type/options";

export default function SidebarTypePlayground() {
  return <><PageBar title="Sidebar, lighter" /><Page width="default"><SidebarTypeOptions /></Page></>;
}
