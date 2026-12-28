"use client";

import { ChevronRight } from "lucide-react";
import { Breadcrumb, type BreadcrumbItem } from "@teamofsilicons/silicon-ui/breadcrumb";
import { PageBar as SiliconPageBar, type PageBarProps } from "@teamofsilicons/silicon-ui/page-bar";
import styles from "./page-bar.module.css";

export type Crumb = BreadcrumbItem;

/** What is above a page sits on its title's line, so the bar is as tall inside a folder as outside one. */
export function PageBar({ trail, title, ...props }: Omit<PageBarProps, "className"> & { trail?: Crumb[] }) {
  if (!trail?.length) return <SiliconPageBar {...props} title={title} className={styles.bar} />;
  return (
    <header className={styles.folder}>
      <div className={styles.path}>
        <Breadcrumb items={trail} includesCurrent={false} maxItems={2} ariaLabel="Folder path" />
        <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
      </div>
      <SiliconPageBar {...props} title={typeof title === "string" ? <span title={title}>{title}</span> : title} className={styles.current} />
    </header>
  );
}
