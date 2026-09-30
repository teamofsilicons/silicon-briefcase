'use client';

import * as React from 'react';
import {
  DropdownMenu as ArcDropdownMenu,
  type DropdownItem,
} from '@/registry/components/dropdown-menu/dropdown-menu';
import { Button } from './button';
import { nodeText } from './arc-compat';

type SlotProps = { children?: React.ReactNode; className?: string };
type TriggerProps = React.ComponentProps<typeof Button> & {
  render?: React.ReactElement<React.ComponentProps<typeof Button>>;
};
type ItemProps = SlotProps & {
  onClick?: () => void;
  onSelect?: () => void;
  disabled?: boolean;
  inset?: boolean;
  variant?: 'default' | 'destructive';
};

/** Keep Briefcase's action callbacks while letting Arc own the actual menu. */
function DropdownMenu({
  children,
  ...props
}: {
  children: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const items: DropdownItem[] = [];
  let trigger: React.ReactElement | undefined;
  let label = 'Actions';
  let align: 'start' | 'center' | 'end' = 'end';
  let separated = false;
  function visit(nodes: React.ReactNode) {
    React.Children.forEach(nodes, (node) => {
      if (
        !React.isValidElement<
          SlotProps & ItemProps & TriggerProps & { align?: typeof align }
        >(node)
      )
        return;
      if (node.type === DropdownMenuTrigger) {
        const { render, children: content, ...triggerProps } = node.props;
        const renderedProps = React.isValidElement<TriggerProps>(render)
          ? render.props
          : undefined;
        label =
          renderedProps?.['aria-label'] ??
          triggerProps['aria-label'] ??
          (nodeText(content) || 'Actions');
        trigger = render ? (
          React.cloneElement(
            render,
            { ...triggerProps, 'aria-label': label },
            content ?? renderedProps?.children,
          )
        ) : (
          <Button {...triggerProps} aria-label={label}>
            {content}
          </Button>
        );
      } else if (node.type === DropdownMenuItem) {
        const icon = React.Children.toArray(node.props.children).find(
          (child) =>
            React.isValidElement<{ children?: React.ReactNode }>(child) &&
            !nodeText(child),
        );
        items.push({
          label: nodeText(node.props.children).trim(),
          onSelect: node.props.onSelect ?? node.props.onClick,
          disabled: node.props.disabled,
          destructive: node.props.variant === 'destructive',
          icon,
          separatorBefore: separated,
        });
        separated = false;
      } else if (node.type === DropdownMenuSeparator) separated = true;
      else {
        if (node.type === DropdownMenuContent)
          align = node.props.align ?? 'end';
        visit(node.props.children);
      }
    });
  }
  visit(children);
  return (
    <ArcDropdownMenu
      {...props}
      label={label}
      items={items}
      trigger={trigger}
      align={align}
    />
  );
}
function DropdownMenuTrigger(_props: TriggerProps) {
  return null;
}
function DropdownMenuContent(
  _props: SlotProps & {
    align?: 'start' | 'center' | 'end';
    side?: 'left' | 'right' | 'top' | 'bottom';
    sideOffset?: number;
    alignOffset?: number;
  },
) {
  return null;
}
function DropdownMenuItem(_props: ItemProps) {
  return null;
}
function DropdownMenuSeparator(_props: SlotProps) {
  return null;
}
function DropdownMenuPortal(_props: SlotProps) {
  return null;
}
function DropdownMenuGroup(_props: SlotProps) {
  return null;
}
function DropdownMenuLabel(_props: SlotProps & { inset?: boolean }) {
  return null;
}
function DropdownMenuShortcut(props: React.ComponentProps<'span'>) {
  return <span {...props} />;
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
};
