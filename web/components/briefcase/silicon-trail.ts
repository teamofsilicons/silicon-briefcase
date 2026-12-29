import type { Crumb } from "@/components/foundation/page/page-bar";
import { briefcaseHref, driveContext } from "@/lib/briefcase/directory";
import type { Drive } from "@/lib/briefcase/types";

/** Whose Briefcase a page is in, above its title: the Silicon's files, or nothing in your own. */
export function siliconTrail(drive?: Drive): Crumb[] {
  return drive?.relation === "custodial" ? [{ label: driveContext(drive, false, false).title, href: briefcaseHref("/files", drive) }] : [];
}
