"use client";

/**
 * The sidebar's one button for adding things: New makes a folder, Upload adds files, in the open folder and drive. Two
 * halves of one pill, with the feel of Workbench's New Task: a hover fades in on one half, and a press darkens it and sends
 * a faint ring out from where it landed. Its other looks are at /playground/new-upload.
 */
import type { PointerEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Plus, Upload } from "lucide-react";
import { useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { useSidebarRail } from "@teamofsilicons/silicon-ui/lib/sidebar-rail";
import { openFiles } from "@/components/briefcase/files-query";
import styles from "./split-pill.module.css";

type Action = "new-folder" | "upload";

/** Taking `data-ripple` off and back on starts the ring again. */
function ripple(event: PointerEvent<HTMLButtonElement>) {
  const half = event.currentTarget;
  const box = half.getBoundingClientRect();
  half.style.setProperty("--x", `${event.clientX - box.left}px`);
  half.style.setProperty("--y", `${event.clientY - box.top}px`);
  delete half.dataset.ripple;
  void half.offsetWidth;
  half.dataset.ripple = "";
}

/** Create in the open folder and drive. Every other page creates at the top of the drive it belongs to. */
export function useCreateHref() {
  const pathname = usePathname();
  const params = useSearchParams();
  return (action: Action) => {
    const query = new URLSearchParams();
    for (const key of pathname === "/files" ? ["path", "drive"] : ["drive"]) {
      const value = params.get(key);
      if (value) query.set(key, value);
    }
    query.set("action", action);
    return `/files?${query}`;
  };
}

/** The looks compared at /playground/new-upload. */
export type PillLook = "white" | "ink" | "tint" | "calm" | "grey" | "line" | "blue";

export function SplitPill({ look = "white" }: { look?: PillLook }) {
  const router = useRouter();
  const rail = useSidebarRail();
  const { closeMenu } = useAppShell();
  const createHref = useCreateHref();
  const start = (action: Action) => { closeMenu(); openFiles(router, createHref(action)); };
  return (
    <div role="group" aria-label="Add to this drive" className={styles.pill} data-look={look} data-folded={rail || undefined}>
      <Button size="sm" className={styles.half} aria-label="New folder" onPointerDown={ripple} onClick={() => start("new-folder")}>
        <Plus size={16} strokeWidth={2.25} aria-hidden="true" />{rail ? null : "New"}
      </Button>
      <Button size="sm" className={styles.half} aria-label="Upload files" onPointerDown={ripple} onClick={() => start("upload")}>
        <Upload size={16} strokeWidth={2.25} aria-hidden="true" />{rail ? null : "Upload"}
      </Button>
    </div>
  );
}
