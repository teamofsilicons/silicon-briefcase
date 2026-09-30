'use client';

import * as React from 'react';
import {
  Select as ArcSelect,
  type SelectProps as ArcSelectProps,
} from '@/registry/components/select/select';
import { nodeText } from './arc-compat';

type SlotProps = { children?: React.ReactNode; className?: string };
type TriggerProps = React.ComponentProps<'button'> & {
  size?: 'sm' | 'default';
};
type ItemProps = SlotProps & { value: string; disabled?: boolean };

/** Translate legacy composition into Arc's documented options model. */
function Select({
  children,
  value,
  ...props
}: Omit<ArcSelectProps, 'label' | 'options' | 'value'> & {
  children?: React.ReactNode;
  value?: string | null;
  label?: string;
}) {
  const options: ArcSelectProps['options'] = [];
  let trigger: TriggerProps = {};
  let placeholder: string | undefined;
  function visit(nodes: React.ReactNode) {
    React.Children.forEach(nodes, (node) => {
      if (
        !React.isValidElement<
          SlotProps &
            Partial<ItemProps> &
            TriggerProps & { placeholder?: string }
        >(node)
      )
        return;
      if (node.type === SelectItem && node.props.value !== undefined)
        options.push({
          value: String(node.props.value),
          label: nodeText(node.props.children),
          disabled: node.props.disabled,
        });
      else {
        if (node.type === SelectTrigger) trigger = node.props;
        if (node.type === SelectValue) placeholder = node.props.placeholder;
        visit(node.props.children);
      }
    });
  }
  visit(children);
  return (
    <ArcSelect
      {...props}
      value={value ?? undefined}
      label={props.label}
      options={options}
      placeholder={props.placeholder ?? placeholder}
      id={trigger.id ?? props.id}
      className={trigger.className ?? props.className}
      aria-label={trigger['aria-label'] ?? props['aria-label']}
      aria-labelledby={trigger['aria-labelledby'] ?? props['aria-labelledby']}
      disabled={props.disabled ?? trigger.disabled}
    />
  );
}

function SelectTrigger(_props: TriggerProps) {
  return null;
}
function SelectValue(
  _props: SlotProps & {
    placeholder?: string;
    children?: React.ReactNode | ((value: unknown) => React.ReactNode);
  },
) {
  return null;
}
function SelectContent(
  _props: SlotProps & {
    align?: 'start' | 'center' | 'end';
    side?: 'top' | 'right' | 'bottom' | 'left';
    sideOffset?: number;
    alignOffset?: number;
    alignItemWithTrigger?: boolean;
  },
) {
  return null;
}
function SelectItem(_props: ItemProps) {
  return null;
}
function SelectGroup(_props: SlotProps) {
  return null;
}
function SelectLabel(_props: SlotProps) {
  return null;
}
function SelectSeparator(_props: SlotProps) {
  return null;
}
function SelectScrollUpButton(_props: SlotProps) {
  return null;
}
function SelectScrollDownButton(_props: SlotProps) {
  return null;
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
