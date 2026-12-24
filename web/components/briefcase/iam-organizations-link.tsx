import { ArrowUpRight } from 'lucide-react';
import styles from './entry.module.css';

export default function IamOrganizationsLink() {
  return (
    <div className={styles.iam}>
      <a
        className={styles.iamLink}
        href="https://iam.teamofsilicons.com/"
        target="_blank"
        rel="noopener noreferrer"
      >
        Create or manage organisations in IAM
        <ArrowUpRight size={14} strokeWidth={2} aria-hidden="true" />
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
      <p className={styles.iamNote}>
        After joining or creating one, review your IAM access selection to share
        it with Briefcase.
      </p>
    </div>
  );
}
