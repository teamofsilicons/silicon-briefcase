/** How light the sidebar can get: its words, icons and parts, side by side. Development only. */
import { notFound } from "next/navigation";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { SidebarTypeOptions } from "@/components/playground/sidebar-type/options";

export default function SidebarTypePlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  return <><PageBar title="Sidebar, lighter" /><Page width="default"><SidebarTypeOptions /></Page></>;
}
