'use client';

// Adapted from Bencho Upload dropzone, MIT © 2026 Lorenzo Cabra.
// https://bencho.dev/blocks/upload-dropzone — see ./LICENSE.txt.
import {
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import { motion, useAnimationControls, useReducedMotion } from 'motion/react';
import { Check, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import styles from './upload-dropzone.module.css';

export type BenchoUploadDropzoneProps = {
  value: File | null;
  onChange: (file: File | null) => void;
  disabled?: boolean;
  /** Selection limit only; the upload service remains the authority. */
  maxBytes?: number;
  label?: string;
  description?: string;
  chooseLabel?: string;
  changeLabel?: string;
  className?: string;
};

const DEFAULT_MAX_BYTES = 5 * 1024 ** 4;

function formatBytes(bytes: number) {
  if (!bytes) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const power = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  return `${(bytes / 1024 ** power).toLocaleString(undefined, { maximumFractionDigits: power ? 1 : 0 })} ${units[power]}`;
}

/** Bencho's folded page and extension tab, driven by the actual chosen file. */
function FilePage({ file }: { file: File }) {
  const extension = file.name.includes('.')
    ? file.name.split('.').at(-1)?.slice(0, 5).toUpperCase()
    : 'FILE';
  return (
    <svg
      className={styles.page}
      width={44}
      height={44}
      viewBox="0 0 40 40"
      fill="none"
      aria-hidden="true"
    >
      <path
        className={styles.pageLine}
        d="M7.75 4A3.25 3.25 0 0 1 11 .75h16c.121 0 .238.048.323.134l10.793 10.793a.46.46 0 0 1 .134.323v24A3.25 3.25 0 0 1 35 39.25H11A3.25 3.25 0 0 1 7.75 36z"
      />
      <path className={styles.pageLine} d="M27 .5V8a4 4 0 0 0 4 4h7.5" />
      <rect
        className={styles.extensionTab}
        width="33"
        height="16"
        x="-1"
        y="18"
        rx="8"
      />
      <text x="15.5" y="29.3" textAnchor="middle" className={styles.extension}>
        {extension || 'FILE'}
      </text>
    </svg>
  );
}

/** Selects a real file. It never starts an upload or invents its progress. */
export function BenchoUploadDropzone({
  value,
  onChange,
  disabled = false,
  maxBytes = DEFAULT_MAX_BYTES,
  label = 'Drop a file here',
  description = 'Make a little room for your next big idea.',
  chooseLabel = 'Choose file',
  changeLabel = 'Change file',
  className,
}: BenchoUploadDropzoneProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const dragDepth = useRef(0);
  const [over, setOver] = useState(false);
  const [error, setError] = useState('');
  const reduced = useReducedMotion();
  const shake = useAnimationControls();
  const gulp = useAnimationControls();
  const active = over && !disabled;

  function refuse(message: string) {
    setError(message);
    if (!reduced)
      void shake.start({
        x: [0, -7, 6, -4, 2, 0],
        transition: { duration: 0.38 },
      });
  }

  function select(files: File[]) {
    if (disabled || !files.length) return;
    if (files.length !== 1) {
      refuse(
        'Choose one file at a time. Your current selection has not changed.',
      );
      return;
    }
    const file = files[0];
    if (file.size > maxBytes) {
      refuse(
        `${file.name} is too large. Choose a file up to ${formatBytes(maxBytes)}.`,
      );
      return;
    }
    setError('');
    onChange(file);
    // Bencho's small "gulp" acknowledges selection, not a completed upload.
    if (!reduced)
      void gulp.start({
        scale: [1.02, 0.985, 1.006, 1],
        transition: { duration: 0.46, times: [0, 0.35, 0.7, 1] },
      });
  }

  function hasFiles(event: DragEvent<HTMLElement>) {
    return Array.from(event.dataTransfer.types).includes('Files');
  }

  function drop(event: DragEvent<HTMLElement>) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setOver(false);
    if (disabled) return;
    if (
      Array.from(event.dataTransfer.items).some(
        (item) => item.webkitGetAsEntry?.()?.isDirectory,
      )
    ) {
      refuse('Choose a file instead of a folder.');
      return;
    }
    const files = Array.from(event.dataTransfer.files);
    if (!files.length)
      refuse('That file could not be read. Try Choose file instead.');
    else select(files);
  }

  function paste(event: ClipboardEvent<HTMLElement>) {
    if (disabled) return;
    const files = Array.from(event.clipboardData.files);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    select(files);
  }

  return (
    <div
      className={[styles.root, className].filter(Boolean).join(' ')}
      onPaste={paste}
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        if (disabled) return;
        dragDepth.current++;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setOver(false);
      }}
      onDrop={drop}
      data-disabled={disabled || undefined}
    >
      <input
        ref={input}
        id={`${id}-file`}
        className={styles.input}
        type="file"
        tabIndex={-1}
        disabled={disabled}
        aria-label={chooseLabel}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        aria-invalid={!!error}
        onChange={(event) => {
          select(Array.from(event.currentTarget.files || []));
          // Selecting the same file again must still dispatch a change.
          event.currentTarget.value = '';
        }}
      />
      <motion.div animate={shake} className={styles.zoneWrap}>
        <motion.div
          animate={gulp}
          className={styles.zone}
          data-over={active || undefined}
          data-selected={!!value || undefined}
          data-refuse={!!error || undefined}
        >
          {value ? (
            <div
              className={styles.selected}
              key={`${value.name}:${value.size}:${value.lastModified}`}
            >
              <FilePage file={value} />
              <div className={styles.fileText}>
                <strong className={styles.fileName} title={value.name}>
                  {value.name}
                </strong>
                <span className={styles.fileMeta}>
                  {formatBytes(value.size)} · Selected
                </span>
              </div>
              <span className={styles.check} aria-hidden="true">
                <Check size={13} strokeWidth={2.5} />
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={disabled}
                aria-label={`Remove ${value.name}`}
                onClick={() => {
                  setError('');
                  onChange(null);
                  choose.current?.focus();
                }}
              >
                <X size={16} aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <>
              <span className={styles.icon} aria-hidden="true">
                <Upload size={21} strokeWidth={1.8} />
              </span>
              <div className={styles.say}>
                <strong>{active ? 'Let it land here' : label}</strong>
                <span>{description}</span>
              </div>
            </>
          )}
          <div className={styles.choices}>
            <Button
              ref={choose}
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              aria-controls={`${id}-file`}
              aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
              onClick={() => input.current?.click()}
            >
              {value ? changeLabel : chooseLabel}
            </Button>
            {value && <span>or drop another file to replace it</span>}
          </div>
        </motion.div>
      </motion.div>
      <p className={styles.help} id={`${id}-help`}>
        One file, up to {formatBytes(maxBytes)}. You can also paste a file here.
      </p>
      <output className={styles.srOnly}>
        {value
          ? `${value.name} selected, ${formatBytes(value.size)}. Ready to upload.`
          : ''}
      </output>
      {error && (
        <p className={styles.error} id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
