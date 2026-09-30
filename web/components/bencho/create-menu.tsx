'use client';

/* Adapted from Bencho's MIT-licensed Create block. Copyright (c) 2026
   Lorenzo Cabra. Original source and geometric notes are preserved in
   upstream/Create.tsx.txt and upstream/Create.css.txt. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import styles from './create-menu.module.css';

export interface BenchoCreateItem {
  id: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void | Promise<void>;
  disabled?: boolean;
}

export interface BenchoCreateMenuProps {
  items: BenchoCreateItem[];
  label?: string;
  disabled?: boolean;
  corner?: number;
  className?: string;
}

/* Bencho: the same liquid, without overshoot. Raising damping alone made
   the original shape creep. Stiffness comes up with it, holding damping
   near critical so width, height and corner arrive together. */
const LIQUID_STILL = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 30,
  mass: 0.5,
};
const CORNER = 28;
const TRIGGER_HEIGHT = 44;
const ROW_HEIGHT = 44;
const PANEL_INSET = 10;
const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** Bencho's pill-to-panel interaction, with Radix handling the menu contract. */
export function BenchoCreateMenu({
  items,
  label = 'Create',
  disabled = false,
  corner = CORNER,
  className,
}: BenchoCreateMenuProps) {
  const [open, setOpen] = useState(false);
  const [sink, setSink] = useState(false);
  const [sayWidth, setSayWidth] = useState<number | null>(null);
  const reduced = useReducedMotion() ?? false;
  const trigger = useRef<HTMLButtonElement>(null);
  const say = useRef<HTMLSpanElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const beat = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enterAtEnd = useRef(false);
  const pendingAction = useRef<BenchoCreateItem | null>(null);
  const unavailable = disabled || items.every((item) => item.disabled);

  /* Bencho: measure twice, once now and once the font is real. Fractional
     glyph widths need the extra pixel or the final letter can be clipped.
     ResizeObserver also covers a translated or changing action label. */
  useLayoutEffect(() => {
    const element = say.current;
    if (!element) return;
    let live = true;
    const measure = () => {
      if (live)
        setSayWidth(Math.ceil(element.getBoundingClientRect().width) + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    void document.fonts?.ready.then(measure);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [label]);

  useEffect(
    () => () => {
      if (beat.current !== null) clearTimeout(beat.current);
    },
    [],
  );

  function changeOpen(next: boolean) {
    if (beat.current !== null) clearTimeout(beat.current);
    if (!next) {
      setSink(false);
      setOpen(false);
      return;
    }
    if (unavailable) return;
    setSink(!reduced);
    /* Bencho: a 60ms handoff overlaps the 120ms press. Waiting for the
       press to finish leaves a still frame, which reads as a stutter. */
    beat.current = setTimeout(
      () => {
        setSink(false);
        setOpen(true);
      },
      reduced ? 0 : 60,
    );
  }

  // Keyboard opening must land on a command; Radix owns subsequent
  // Arrow, Home, End, typeahead, disabled-item skipping and Escape behavior.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const commands = content.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([data-disabled])',
      );
      const command = enterAtEnd.current
        ? commands?.[commands.length - 1]
        : commands?.[0];
      command?.focus({ preventScroll: true });
      enterAtEnd.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  /* Bencho: glyph + gap + label + padding determines the resting width.
     The larger hit height is a Briefcase adaptation for touch use. */
  const pillWidth = 18 + 8 + (sayWidth ?? label.length * 8) + 34;
  const panelWidth = Math.max(212, pillWidth);
  const panelHeight =
    PANEL_INSET * 2 +
    items.length * ROW_HEIGHT +
    Math.max(0, items.length - 1) * 2;
  const panelRadius = clamp(corner, 0, 40);
  const pillRadius = Math.min(
    TRIGGER_HEIGHT / 2,
    panelRadius * (TRIGGER_HEIGHT / 2 / CORNER),
  );
  const rowRadius = Math.min(
    ROW_HEIGHT / 2,
    Math.max(0, panelRadius - PANEL_INSET),
  );
  const geometry = {
    '--pill-w': `${pillWidth}px`,
    '--pill-h': `${TRIGGER_HEIGHT}px`,
    '--panel-w': `${panelWidth}px`,
    '--panel-h': `${panelHeight}px`,
    '--crt-row-r': `${rowRadius}px`,
    '--crt-shut-r': `${pillRadius}px`,
  } as CSSProperties;

  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={changeOpen}>
      <div
        className={cn(styles.stage, className)}
        data-open={open || undefined}
        data-sink={sink || undefined}
        style={geometry}
      >
        <div className={styles.restingBody} aria-hidden="true" />
        <DropdownMenu.Trigger asChild>
          <button
            ref={trigger}
            type="button"
            className={styles.pill}
            disabled={unavailable}
            aria-hidden={open || undefined}
            tabIndex={open ? -1 : 0}
            onKeyDown={(event) => {
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                enterAtEnd.current = true;
                changeOpen(true);
              }
              if (event.key === 'Escape' && sink) {
                event.preventDefault();
                changeOpen(false);
              }
            }}
          >
            <span className={styles.glyph} aria-hidden="true">
              <Plus size={16} strokeWidth={2} />
            </span>
            <span className={styles.say}>
              <span ref={say}>{label}</span>
            </span>
          </button>
        </DropdownMenu.Trigger>
      </div>
      <AnimatePresence>
        {open && (
          <DropdownMenu.Portal key="create-menu" forceMount>
            <DropdownMenu.Content
              asChild
              forceMount
              align="end"
              side="bottom"
              sideOffset={-TRIGGER_HEIGHT}
              collisionPadding={12}
              loop
              onCloseAutoFocus={(event) => {
                const action = pendingAction.current;
                if (!action) return;
                pendingAction.current = null;
                event.preventDefault();
                // Restore the invoking control before an action opens a dialog,
                // so that dialog can return focus here after it closes.
                trigger.current?.focus({ preventScroll: true });
                queueMicrotask(() => {
                  void action.onSelect();
                });
              }}
            >
              <motion.div
                ref={content}
                className={styles.panel}
                style={geometry}
                aria-label={label}
                initial="closed"
                animate="open"
                exit="closed"
              >
                {/* Bencho: one shape, no goo filter. Filtering a single shape
                damages its corners; the liquid feeling is in the timing. */}
                <motion.div
                  className={styles.body}
                  aria-hidden="true"
                  variants={{
                    closed: {
                      width: pillWidth,
                      height: TRIGGER_HEIGHT,
                      borderRadius: pillRadius,
                      backgroundColor: 'var(--brand-primary)',
                      borderColor: 'var(--brand-primary)',
                    },
                    open: {
                      width: panelWidth,
                      height: panelHeight,
                      borderRadius: panelRadius,
                      backgroundColor: 'var(--surface-raised)',
                      borderColor: 'var(--border)',
                    },
                  }}
                  transition={reduced ? { duration: 0 } : LIQUID_STILL}
                />
                <div className={styles.menu}>
                  {items.map((item, index) => (
                    <DropdownMenu.Item
                      key={item.id}
                      asChild
                      disabled={item.disabled}
                      onSelect={() => {
                        pendingAction.current = item;
                        changeOpen(false);
                      }}
                    >
                      <motion.button
                        type="button"
                        className={styles.item}
                        disabled={item.disabled}
                        variants={{
                          closed: { opacity: 0, y: reduced ? 0 : 6 },
                          open: { opacity: 1, y: 0 },
                        }}
                        transition={
                          reduced
                            ? { duration: 0 }
                            : {
                                duration: 0.15,
                                delay: open ? (30 + index * 22) / 1000 : 0,
                              }
                        }
                      >
                        <span className={styles.glyph} aria-hidden="true">
                          {item.icon}
                        </span>
                        <span>{item.label}</span>
                      </motion.button>
                    </DropdownMenu.Item>
                  ))}
                </div>
              </motion.div>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        )}
      </AnimatePresence>
    </DropdownMenu.Root>
  );
}
