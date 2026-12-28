/** Designs for Settings, with made-up numbers. Development only. */
import { notFound } from "next/navigation";
import { Page } from "@/components/foundation/layout/layout";
import { PageBar } from "@/components/foundation/page/page-bar";
import { SettingsOptions } from "@/components/playground/settings/options";

export default function SettingsPlayground() {
  if (process.env.NODE_ENV === "production") notFound();
  return <><PageBar title="Settings, designs" /><Page><SettingsOptions /></Page></>;
}
