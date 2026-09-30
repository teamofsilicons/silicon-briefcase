'use client';

import * as React from 'react';
import * as Primitive from '@radix-ui/react-dialog';
import {
  Drawer as ArcDrawer,
  DrawerContent as ArcDrawerContent,
} from '@/registry/components/drawer/drawer';
import {
  DialogClose as SheetClose,
  DialogTrigger as SheetTrigger,
} from './dialog';
import { overlayParts, useOverlayFocusReturn } from './arc-compat';
import { cn } from '@/lib/utils';
import styles from './arc-compat.module.css';

const Sheet = ArcDrawer;
function SheetContent({
  children,
  title,
  description,
  showCloseButton = true,
  className,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: Omit<React.ComponentProps<typeof ArcDrawerContent>, 'title'> & {
  title?: string;
  showCloseButton?: boolean;
}) {
  const focusHandlers = useOverlayFocusReturn({
    onOpenAutoFocus,
    onCloseAutoFocus,
  });
  const parts = overlayParts(children, {
    title: SheetTitle,
    description: SheetDescription,
    header: SheetHeader,
  });
  return (
    <ArcDrawerContent
      data-slot="sheet-content"
      {...props}
      {...focusHandlers}
      title={title ?? parts.title}
      description={description ?? (parts.description || undefined)}
      className={cn(!showCloseButton && styles.noClose, className)}
    >
      {parts.body}
    </ArcDrawerContent>
  );
}
function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(styles.header, className)}
      {...props}
    />
  );
}
function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn(styles.footer, className)}
      {...props}
    />
  );
}
function SheetTitle(props: React.ComponentProps<typeof Primitive.Title>) {
  return <Primitive.Title data-slot="sheet-title" {...props} />;
}
function SheetDescription(
  props: React.ComponentProps<typeof Primitive.Description>,
) {
  return <Primitive.Description data-slot="sheet-description" {...props} />;
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
