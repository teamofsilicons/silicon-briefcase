'use client';

import {
  Checkbox as ArcCheckbox,
  type CheckboxProps,
} from '@/registry/components/checkbox/checkbox';

function Checkbox({
  checked,
  indeterminate,
  onCheckedChange,
  ...props
}: Omit<CheckboxProps, 'onCheckedChange'> & {
  indeterminate?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <ArcCheckbox
      data-slot="checkbox"
      {...props}
      checked={indeterminate ? 'indeterminate' : checked}
      onCheckedChange={(next) => onCheckedChange?.(next === true)}
    />
  );
}

export { Checkbox };
