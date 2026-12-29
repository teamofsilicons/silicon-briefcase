/** Sidebar arrangements side by side. Development only. */
import { notFound } from "next/navigation";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { SidebarOptions } from "@/components/playground/sidebar/options";

export default function SidebarPlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  return <><PageBar title="Sidebar options" /><Page width="default"><SidebarOptions /></Page></>;
}
