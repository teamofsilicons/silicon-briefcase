"use client";

/**
 * The filters over a list of files: one 28px button each, waiting with its name and filled once it is set. Each opens the
 * same menu as the three dots, with a check beside the choice in use.
 */
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { ChipButton, type ChipButtonProps } from "@teamofsilicons/silicon-ui/chip";
import { DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuRoot, DropdownMenuTrigger } from "@teamofsilicons/silicon-ui/dropdown-menu";
import { Input } from "@teamofsilicons/silicon-ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@teamofsilicons/silicon-ui/popover";
import styles from "./file-filters.module.css";

type FilterButtonProps = Omit<ChipButtonProps, "children"> & { label: string; shown?: string };

/** `shown` is the value in use, in words. A menu passes the rest (its ref, state and handlers) on to the button. */
export function FilterButton({ label, shown, ...props }: FilterButtonProps) {
  return (
    <ChipButton {...props} size={24} shrink variant={shown ? "tint" : "ring"} className={styles.button} aria-label={`${label}: ${shown ?? "any"}`}>
      <span className={styles.words}>
        <span>{label}</span>
        {shown ? <span className={styles.value}>{shown}</span> : null}
        <ChevronDown className={styles.chevron} size={14} strokeWidth={2} aria-hidden="true" />
      </span>
    </ChipButton>
  );
}

export type FilterOption = { value: string; label: string };

/** `any` names the first choice, which removes the filter. `onClosed` takes focus once the menu closes, in place of its button. */
export function FilterMenu({ label, any, value, options, onChange, disabled, onClosed }: { label: string; any: string; value: string; options: FilterOption[]; onChange: (value: string) => void; disabled?: boolean; onClosed?: () => void }) {
  return (
    // The page stays usable behind it, so another filter opens with one click.
    <DropdownMenuRoot modal={false}>
      <DropdownMenuTrigger asChild>
        <FilterButton label={label} shown={value ? options.find(option => option.value === value)?.label ?? "Selected" : undefined} disabled={disabled} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={styles.menu} onCloseAutoFocus={onClosed && (event => { event.preventDefault(); onClosed(); })}>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          <DropdownMenuRadioItem value="">{any}</DropdownMenuRadioItem>
          {options.map(option => <DropdownMenuRadioItem key={option.value} value={option.value}>{option.label}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

/** Trust is any whole number from 1 to 255, so it is typed and not picked. */
export function TrustFilter({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return (
    <Popover>
      <PopoverTrigger asChild><FilterButton label="Trust" shown={value ? `${value} or more` : undefined} disabled={disabled} /></PopoverTrigger>
      <PopoverContent align="start" aria-label="Trust" className={styles.panel}>
        <Input label="Minimum trust" type="number" min={1} max={255} step={1} placeholder="Any trust" value={value} onChange={event => onChange(event.target.value)} />
      </PopoverContent>
    </Popover>
  );
}

export function Filters({ label, active, onClear, children }: { label: string; active: boolean; onClear: () => void; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className={styles.filters}>
      {children}
      {active ? <Button size="xs" variant="ghost" className={styles.clear} onClick={onClear}>Clear</Button> : null}
    </div>
  );
}
