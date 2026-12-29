"use client";

/**
 * Every page's sections and rows: an h2 over an open list, or over a group of settings on one soft fill. A row has a lead
 * (a photo or a 28px tile), a title over one detail line, and what it can do at its end; more than one thing goes in its
 * three-dot menu (briefcase/row-menu.tsx).
 */
import type { ComponentType, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Badge } from "@teamofsilicons/silicon-ui/badge";
import { SkeletonBlock } from "@/components/foundation/feedback/skeleton-block";
import styles from "./rows.module.css";

/**
 * A section: its h2 (and a count, and a line under it) over its rows. Without a title the rows stand alone (the page bar
 * names them, and `label` says it). `fill` sets a group of settings on one soft fill; `tone="danger"` is that fill in red.
 */
export function Section({ id, title, count, label, description, fill, tone, children }: { id: string; title?: string; count?: number; label?: string; description?: ReactNode; fill?: boolean; tone?: "danger"; children: ReactNode }) {
  const filled = tone ?? (fill ? "" : undefined);
  return (
    <section className={styles.section} aria-labelledby={title ? id : undefined} aria-label={title ? undefined : label}>
      {title ? (
        <div className={styles.headBlock}>
          <div className={styles.head}>
            <h2 id={id} className={styles.title}>{title}</h2>
            {count ? <Badge size="sm" tone="neutral">{count}</Badge> : null}
          </div>
          {description ? <p className={styles.description}>{description}</p> : null}
        </div>
      ) : null}
      <ul data-sq={filled === undefined ? undefined : "surface"} className={styles.rows} data-fill={filled}>{children}</ul>
    </section>
  );
}

type Words = { title: ReactNode; detail?: ReactNode; error?: string | null; /** The title is a sentence: it may take a second line on a phone. */ wrap?: boolean; };
const Text = ({ title, detail, error, wrap }: Words) => (
  <span className={styles.text}>
    <span className={styles.rowTitle} data-wrap={wrap ? "" : undefined}>{title}</span>
    {detail ? <span className={styles.rowDetail}>{detail}</span> : null}
    {error ? <span className={styles.rowError} role="alert">{error}</span> : null}
  </span>
);

/** One row. `wide` lets two buttons go under the words on a phone; a single button stays at the end. */
export function Row({ lead, wide, children, ...words }: Words & { lead: ReactNode; wide?: boolean; children?: ReactNode }) {
  return (
    <li className={styles.row} data-wide={wide ? "" : undefined}>
      {lead}
      <Text {...words} />
      {children ? <span className={styles.actions}>{children}</span> : null}
    </li>
  );
}

type ItemProps = Words & { lead: ReactNode; end?: ReactNode; label?: string; children?: ReactNode };

/** A row that goes to `href`; `end` sits at its end, inside the link, and the row's own buttons (`children`) after it. */
export function LinkItem({ href, lead, end, label, replace, scroll, children, ...words }: ItemProps & { href: string; replace?: boolean; scroll?: boolean }) {
  return (
    <li className={styles.item}>
      <Link href={href} replace={replace} scroll={scroll} className={styles.link} aria-label={label}>
        {lead}
        <Text {...words} />
        {end ? <span className={styles.end}>{end}</span> : null}
        <ChevronRight className={styles.chevron} size={16} strokeWidth={2} aria-hidden="true" />
      </Link>
      {children ? <span className={styles.itemActions}>{children}</span> : null}
    </li>
  );
}

/** A row that opens something in place (a team, a folder), with its own buttons (`children`) after it. */
export function ActionItem({ onClick, lead, end, label, children, ...words }: ItemProps & { onClick: () => void }) {
  return (
    <li className={styles.item}>
      <button type="button" className={styles.link} onClick={onClick} aria-label={label}>
        {lead}
        <Text {...words} />
        {end ? <span className={styles.end}>{end}</span> : null}
      </button>
      {children ? <span className={styles.itemActions}>{children}</span> : null}
    </li>
  );
}

/** People or Silicons across the whole page, under their columns' names: who, their ID, and one thing about them. On a phone
 *  the ID goes under the name. */
export const Columns = ({ label, heads, children }: { label: string; heads: [string, string, string]; children: ReactNode }) => (
  <section className={styles.columns} aria-label={label}>
    <div className={styles.columnHeads} aria-hidden="true">{heads.map(head => <span key={head}>{head}</span>)}</div>
    <ul className={styles.rows}>{children}</ul>
  </section>
);
export function ColumnRow({ href, label, lead, title, id, end, children }: { href?: string; label?: string; lead: ReactNode; title: ReactNode; id?: ReactNode; end?: ReactNode; children?: ReactNode }) {
  const cells = <>{lead}<span className={styles.rowTitle}>{title}</span><span className={styles.columnId}>{id}</span><span className={styles.columnEnd}>{end}</span></>;
  return (
    <li className={styles.item}>
      {href ? <Link href={href} className={styles.columnRow} aria-label={label}>{cells}</Link> : <div className={styles.columnRow}>{cells}</div>}
      {children ? <span className={styles.itemActions}>{children}</span> : null}
    </li>
  );
}

/** A row on its own (no section) that is a link, a chevron at its end: Security's Activity, Connected apps' permissions. */
export function LinkRow({ href, lead, title, detail, end }: { href: string; lead: ReactNode; title: ReactNode; detail?: ReactNode; end?: ReactNode }) {
  return (
    <Link href={href} data-sq="surface" className={styles.linkRow}>
      {lead}
      <span className={styles.text}>
        <span className={styles.rowTitle}>{title}</span>
        {detail ? <span className={styles.rowDetail}>{detail}</span> : null}
      </span>
      {end ? <span className={styles.end}>{end}</span> : null}
      <ChevronRight className={styles.chevron} size={16} strokeWidth={2} aria-hidden="true" />
    </Link>
  );
}

/**
 * A section while its rows load, in the rows' own size: a tile and the two lines of each row, at the row's
 * height, so the list arrives in place. Announced once as `label`, never as shapes.
 * `title` holds the room of a section heading above the rows.
 */
export function SectionSkeleton({ rows = 4, title = false, fill, label = "Loading" }: { rows?: number; title?: boolean; fill?: boolean; label?: string }) {
  return (
    <div className={styles.section} role="status" aria-busy="true" aria-label={label}>
      {title ? <span className={styles.headSkeleton}><SkeletonBlock width="7rem" height="0.875rem" /></span> : null}
      <ul data-sq={fill ? "surface" : undefined} className={styles.rows} data-fill={fill ? "" : undefined} aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <li key={index} className={styles.row}>
            <SkeletonBlock width="28px" height="28px" index={index} />
            <span className={styles.textSkeleton}>
              <SkeletonBlock width={`${[44, 32, 52, 38, 28, 46][index % 6]}%`} height="0.875rem" index={index} />
              <SkeletonBlock width={`${[24, 30, 20, 26, 22, 28][index % 6]}%`} height="0.75rem" index={index} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A 28px grey tile holding an icon, the lead of a row that has no mark of its own. */
export const Tile = ({ children }: { children: ReactNode }) => <span data-sq="surface" className={styles.icon} aria-hidden="true">{children}</span>;

/** A setting's own icon, the lead of its row: Kubai's duotone, as for files, in one grey and with no tile, as nothing here is a file. */
export const SettingIcon = ({ icon: Icon }: { icon: ComponentType<{ size: number }> }) => <span className={styles.settingIcon} aria-hidden="true"><Icon size={24} /></span>;

/** The information in a detail line ("3 weeks ago"), in the text colour, as on Home's app cards. */
export const Strong = ({ children }: { children: ReactNode }) => <span className={styles.strong}>{children}</span>;
