"use client";

/** New and Upload as Silicon UI's ButtonGroup, unstyled. Tried on 25 December 2026; the sidebar keeps the split pill. */
import { useRouter } from "next/navigation";
import { Plus, Upload } from "lucide-react";
import { useAppShell } from "@teamofsilicons/silicon-ui/app-shell";
import { ButtonGroup, type ButtonGroupVariant } from "@teamofsilicons/silicon-ui/button-group";
import { useSidebarRail } from "@teamofsilicons/silicon-ui/lib/sidebar-rail";
import { useCreateHref } from "@/components/foundation/shell/split-pill";
import styles from "./button-group.module.css";

type Action = Parameters<ReturnType<typeof useCreateHref>>[0];

export function AddFiles({ variant = "outline" }: { variant?: ButtonGroupVariant }) {
  const router = useRouter();
  const rail = useSidebarRail();
  const { closeMenu } = useAppShell();
  const createHref = useCreateHref();
  const start = (action: Action) => { closeMenu(); router.push(createHref(action)); };
  // Folded, the two stack as icons, in the rows' width.
  const words = (text: string) => rail ? { iconOnly: true } : { content: text };
  return (
    <div className={styles.place}>
      <ButtonGroup
        label="Add to this drive"
        size="sm"
        variant={variant}
        orientation={rail ? "vertical" : "horizontal"}
        items={[
          { id: "new-folder", label: "New folder", icon: <Plus aria-hidden="true" />, onSelect: () => start("new-folder"), ...words("New") },
          { id: "upload", label: "Upload files", icon: <Upload aria-hidden="true" />, onSelect: () => start("upload"), ...words("Upload") },
        ]}
      />
    </div>
  );
}
