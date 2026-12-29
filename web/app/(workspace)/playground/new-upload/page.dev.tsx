/** Looks for the sidebar's New and Upload pill. Development only. */
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { PillOptions } from "@/components/playground/sidebar/pill-options";

export default function PillPlayground() {
  return <><PageBar title="New and Upload" /><Page><PillOptions /></Page></>;
}
