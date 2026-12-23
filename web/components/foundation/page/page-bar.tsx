"use client";

import { Breadcrumb, type BreadcrumbItem } from "@teamofsilicons/silicon-ui/breadcrumb";
import { PageBar as SiliconPageBar, type PageBarProps } from "@teamofsilicons/silicon-ui/page-bar";
import styles from "./page-bar.module.css";

export type Crumb = BreadcrumbItem;

/** A folder can have several ancestors. Keep the entire path and the title pinned together. */
export function PageBar({ trail, ...props }: Omit<PageBarProps, "className"> & { trail?: Crumb[] }) {
  const bar = <SiliconPageBar {...props} className={styles.bar} />;
  if (!trail?.length) return bar;
  return (
    <header className={styles.folder}>
      <div className={styles.path}>
        <Breadcrumb items={trail} includesCurrent={false} maxItems={3} ariaLabel="Folder path" />
      </div>
      {bar}
    </header>
  );
}
