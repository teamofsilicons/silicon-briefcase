/**
 * The Briefcase mark and wordmark, drawn as the account site draws its own (silicon-accounts
 * components/foundation/shell/brand-mark.tsx): a small solid glyph in ink beside "Team of Silicons Briefcase", the
 * product name muted. The glyph is a briefcase in the same geometric language as the Accounts square and circle: a
 * rounded body under a handle, in currentColor.
 */
import styles from './shell.module.css';

/** The briefcase glyph, cropped to its own bounds (20 × 16). */
export function BriefcaseGlyph({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 16"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M7 0h6a2 2 0 0 1 2 2v1.5h-2V2.2a.2.2 0 0 0-.2-.2H7.2a.2.2 0 0 0-.2.2v1.3H5V2a2 2 0 0 1 2-2Z" />
      <rect y="4" width="20" height="12" rx="2.4" />
    </svg>
  );
}

/** The top bar's mark: the glyph in ink. */
export function BrandMark() {
  return (
    <span className={styles.brandMark} aria-hidden="true">
      <BriefcaseGlyph />
    </span>
  );
}

/** "Team of Silicons Briefcase", with "Briefcase" muted. */
export function Wordmark() {
  return (
    <>
      <BrandMark />
      <span className={styles.brandText}>
        Team of Silicons <b className={styles.brandProduct}>Briefcase</b>
      </span>
    </>
  );
}

/** The app icon: the glyph on a grey squircle tile, for sign-in and shared-link pages. */
export function AppIcon() {
  return (
    <span data-sq="surface" className={styles.appIcon} aria-hidden="true">
      <BriefcaseGlyph />
    </span>
  );
}
