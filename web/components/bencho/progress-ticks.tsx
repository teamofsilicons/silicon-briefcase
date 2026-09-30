'use client';

// Adapted from Bencho's Progress block. Copyright (c) 2026 Lorenzo Cabra.
// MIT licence: ./LICENSE.txt. The displayed value is real upload progress.
import styles from './progress-ticks.module.css';

const TICKS = 34;

export function BenchoProgressTicks({
  value,
  label,
}: {
  value: number;
  label: string;
}) {
  const shown = Math.round(Math.min(100, Math.max(0, value)));
  const filled = Math.round((shown / 100) * TICKS);
  return (
    <div className={styles.progress}>
      <div className={styles.heading}>
        <span className={styles.figure} aria-hidden="true">
          {shown}
          <i>%</i>
        </span>
        <span>{label}</span>
      </div>
      <progress className="sr-only" aria-label={label} max={100} value={shown} />
      <div className={styles.ticks} aria-hidden="true">
        {Array.from({ length: TICKS }, (_, index) => (
          <div
            key={index}
            className={styles.tick}
            data-on={index < filled}
            style={{
              height: `${52 + Math.round(Math.sin(index / 3.1) * 14) + (index < filled ? 26 : 0)}%`,
            }}
          />
        ))}
      </div>
    </div>
  );
}
