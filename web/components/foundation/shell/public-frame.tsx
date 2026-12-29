import Link from "next/link";
import type { ReactNode } from "react";
import { BRAND_NAME, Wordmark } from "@/components/foundation/brand/app-mark";
import { SkipLink } from "@/components/foundation/layout/layout";
import styles from "./shell.module.css";

export function PublicFrame({ end, children }: { end?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.publicFrame}>
      <SkipLink href="#main" />
      <header className={styles.top}>
        <Link href="/" aria-label={`${BRAND_NAME}, home`} data-sq="surface" className={styles.brand}>
          <Wordmark />
        </Link>
        {end}
      </header>
      <main id="main" className={styles.main} tabIndex={-1}>{children}</main>
    </div>
  );
}
