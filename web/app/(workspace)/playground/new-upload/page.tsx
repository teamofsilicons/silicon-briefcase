/** Looks for the sidebar's New and Upload pill. Development only. */
import { notFound } from "next/navigation";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { PillOptions } from "@/components/playground/sidebar/pill-options";

export default function PillPlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  return <><PageBar title="New and Upload" /><Page><PillOptions /></Page></>;
}
