'use client';

/**
 * Page primitives, as on the account site (silicon-accounts components/foundation/layout and
 * components/account/parts):
 *   <PageBar>   pinned to the top of the page box: the path back on nested pages, the page's h1, its buttons
 *   <Page>      the one page container: a narrow centred column (or the full width for grids)
 *   <Section>   an h2 (and a count) over one boxed list of rows
 *   <Row>       one row: a lead (a 28px tile), the title over one detail line, its buttons at the end
 *   <RowLink>   a whole row that goes somewhere, with an optional menu beside it
 *   <Tile>      a 28px grey tile holding an icon
 *   <Facts>     label and value pairs with hairlines between them
 */
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Badge } from '@teamofsilicons/silicon-ui/badge';
import { Breadcrumb } from '@teamofsilicons/silicon-ui/breadcrumb';
import styles from './page.module.css';

const cx = (...names: Array<string | false | null | undefined>) =>
  names.filter(Boolean).join(' ');

export type Crumb = {
  label: string;
  href?: string;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
};

/** In-app navigation for a link: a plain click runs `go`; a modified click opens the address as usual. */
export function follow(go: () => void) {
  return (event: MouseEvent<HTMLElement>) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    go();
  };
}

export function PageBar({
  crumbs,
  title,
  actions,
}: {
  /** The path above the title on nested pages, from the top level to the parent. */
  crumbs?: Crumb[];
  title: string;
  actions?: ReactNode;
}) {
  return (
    <div className={styles.bar}>
      {crumbs?.length ? (
        <Breadcrumb
          ariaLabel="Folder path"
          maxItems={4}
          items={[...crumbs, { label: title }]}
        />
      ) : null}
      <div className={styles.barRow}>
        <h1 className={styles.barTitle}>{title}</h1>
        {actions ? <div className={styles.barActions}>{actions}</div> : null}
      </div>
    </div>
  );
}

export function Page({
  width = 'narrow',
  className,
  children,
}: {
  width?: 'narrow' | 'wide';
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cx(styles.page, className)} data-width={width}>
      {children}
    </div>
  );
}

/** One line of context under the page bar, in the soft grey. */
export function Lead({ children }: { children: ReactNode }) {
  return <p className={styles.lead}>{children}</p>;
}

export function Section({
  id,
  title,
  count,
  description,
  actions,
  label,
  tone,
  bare,
  children,
}: {
  id: string;
  title?: string;
  count?: number;
  description?: ReactNode;
  /** Buttons at the heading's end. */
  actions?: ReactNode;
  /** Names the list when it has no title. */
  label?: string;
  tone?: 'danger';
  /** The content is not a list of rows (a grid, a form): no box. */
  bare?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={styles.section}
      aria-labelledby={title ? id : undefined}
      aria-label={title ? undefined : label}
    >
      {title ? (
        <div className={styles.headBlock}>
          <div className={styles.head}>
            <h2 id={id} className={styles.title}>
              {title}
            </h2>
            {count ? (
              <Badge size="sm" tone="neutral">
                {count}
              </Badge>
            ) : null}
            {actions ? (
              <span className={styles.headActions}>{actions}</span>
            ) : null}
          </div>
          {description ? (
            <p className={styles.description}>{description}</p>
          ) : null}
        </div>
      ) : null}
      {bare ? (
        children
      ) : (
        <ul data-sq="surface" className={styles.rows} data-tone={tone}>
          {children}
        </ul>
      )}
    </section>
  );
}

export function Row({
  lead,
  title,
  detail,
  error,
  wide,
  children,
  className,
}: {
  lead?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  error?: string | null;
  /** Two or more buttons go under the words on a phone. */
  wide?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <li className={cx(styles.row, className)} data-wide={wide ? '' : undefined}>
      {lead}
      <span className={styles.text}>
        <span className={styles.rowTitle}>{title}</span>
        {detail ? <span className={styles.rowDetail}>{detail}</span> : null}
        {error ? (
          <span className={styles.rowError} role="alert">
            {error}
          </span>
        ) : null}
      </span>
      {children ? <span className={styles.actions}>{children}</span> : null}
    </li>
  );
}

export function RowLink({
  href,
  onOpen,
  lead,
  title,
  detail,
  end,
  menu,
  chevron = true,
  label,
  selected,
}: {
  href: string;
  /** In-app navigation for a plain click; without it the link navigates as usual. */
  onOpen?: () => void;
  lead?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  /** Before the chevron, inside the link (a badge, a time). */
  end?: ReactNode;
  /** Beside the link: a row's own menu of actions. */
  menu?: ReactNode;
  chevron?: boolean;
  label?: string;
  selected?: boolean;
}) {
  return (
    <li className={styles.linkItem} data-selected={selected ? '' : undefined}>
      <a
        href={href}
        className={styles.link}
        aria-label={label}
        onClick={onOpen ? follow(onOpen) : undefined}
      >
        {lead}
        <span className={styles.text}>
          <span className={styles.rowTitle}>{title}</span>
          {detail ? <span className={styles.rowDetail}>{detail}</span> : null}
        </span>
        {end ? <span className={styles.end}>{end}</span> : null}
        {chevron ? (
          <ChevronRight
            className={styles.chevron}
            size={16}
            strokeWidth={2}
            aria-hidden="true"
          />
        ) : null}
      </a>
      {menu ? <span className={styles.menu}>{menu}</span> : null}
    </li>
  );
}

/** A whole row that acts in place (a choice in a dialog), with a chevron. */
export function RowButton({
  onClick,
  lead,
  title,
  detail,
  end,
  disabled,
  chevron = true,
}: {
  onClick: () => void;
  lead?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  end?: ReactNode;
  disabled?: boolean;
  chevron?: boolean;
}) {
  return (
    <li className={styles.linkItem}>
      {/* A list row is the control here: Silicon UI's Button centres a label and cannot hold a row's layout. */}
      <button
        type="button"
        className={styles.link + ' ' + styles.rowButton}
        disabled={disabled}
        onClick={onClick}
      >
        {lead}
        <span className={styles.text}>
          <span className={styles.rowTitle}>{title}</span>
          {detail ? <span className={styles.rowDetail}>{detail}</span> : null}
        </span>
        {end ? <span className={styles.end}>{end}</span> : null}
        {chevron ? (
          <ChevronRight
            className={styles.chevron}
            size={16}
            strokeWidth={2}
            aria-hidden="true"
          />
        ) : null}
      </button>
    </li>
  );
}

/** A row of free content inside a Section's box (a form under the row it changes). */
export function RowBody({
  children,
  plain,
}: {
  children: ReactNode;
  /** The box holds only this (a form): even padding on white, not indented under a row. */
  plain?: boolean;
}) {
  return (
    <li className={styles.rowBody} data-plain={plain ? '' : undefined}>
      {children}
    </li>
  );
}

/** A banner across the top of the page box, such as the testing environment's. */
export function Banner({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <aside className={styles.banner} aria-label={title}>
      <span className={styles.bannerText}>
        <strong>{title}</strong>
        {children ? <span>{children}</span> : null}
      </span>
      {action}
    </aside>
  );
}

/** A 28px grey tile with an icon, the lead of a row that has no mark of its own. */
export function Tile({
  children,
  tone,
}: {
  children: ReactNode;
  /** A CSS colour for a tinted tile (a file's kind). */
  tone?: string;
}) {
  return (
    <span
      data-sq="surface"
      className={styles.tile}
      data-tone={tone ? '' : undefined}
      style={tone ? ({ '--tile-tone': tone } as CSSProperties) : undefined}
      aria-hidden="true"
    >
      {children}
    </span>
  );
}

/** The information in a detail line, in the text colour. */
export const Strong = ({ children }: { children: ReactNode }) => (
  <span className={styles.strong}>{children}</span>
);

export function Facts({
  items,
}: {
  items: { label: string; value: ReactNode }[];
}) {
  return (
    <dl data-sq="surface" className={styles.facts}>
      {items.map((item) => (
        <div key={item.label} className={styles.fact}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Dialog actions at the end: Cancel (ghost), then the primary action. */
export function DialogActions({ children }: { children: ReactNode }) {
  return <div className={styles.dialogActions}>{children}</div>;
}

/** Fields stacked in a form, 16px apart. */
export function Fields({ children }: { children: ReactNode }) {
  return <div className={styles.fields}>{children}</div>;
}

/** A small note under a field or a list, in --text-secondary. */
export function Note({
  children,
  tone,
}: {
  children: ReactNode;
  tone?: 'danger';
}) {
  return (
    <p
      className={styles.note}
      data-tone={tone}
      role={tone === 'danger' ? 'alert' : undefined}
    >
      {children}
    </p>
  );
}
