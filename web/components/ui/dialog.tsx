'use client';

import * as React from 'react';
import * as Primitive from '@radix-ui/react-dialog';
import {
  Dialog as ArcDialog,
  DialogContent as ArcDialogContent,
  DialogTrigger as ArcDialogTrigger,
  DialogClose as ArcDialogClose,
} from '@/registry/components/dialog/dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { overlayParts, useOverlayFocusReturn } from './arc-compat';
import styles from './arc-compat.module.css';

const Dialog = ArcDialog;
const DialogPortal = Primitive.Portal;
const DialogOverlay = Primitive.Overlay;

function DialogTrigger({
  render,
  children,
  ...props
}: React.ComponentProps<typeof ArcDialogTrigger> & {
  render?: React.ReactElement<{ children?: React.ReactNode }>;
}) {
  return (
    <ArcDialogTrigger {...props} asChild={!!render || props.asChild}>
      {render
        ? React.cloneElement(render, {}, children ?? render.props.children)
        : children}
    </ArcDialogTrigger>
  );
}
function DialogClose({
  render,
  children,
  ...props
}: React.ComponentProps<typeof ArcDialogClose> & {
  render?: React.ReactElement<{ children?: React.ReactNode }>;
}) {
  return (
    <ArcDialogClose {...props} asChild={!!render || props.asChild}>
      {render
        ? React.cloneElement(render, {}, children ?? render.props.children)
        : children}
    </ArcDialogClose>
  );
}
function DialogContent({
  children,
  title,
  description,
  showCloseButton = true,
  className,
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: Omit<React.ComponentProps<typeof ArcDialogContent>, 'title'> & {
  title?: string;
  showCloseButton?: boolean;
}) {
  const focusHandlers = useOverlayFocusReturn({
    onOpenAutoFocus,
    onCloseAutoFocus,
  });
  const parts = overlayParts(children, {
    title: DialogTitle,
    description: DialogDescription,
    header: DialogHeader,
  });
  return (
    <ArcDialogContent
      data-slot="dialog-content"
      {...props}
      {...focusHandlers}
      title={title ?? parts.title}
      description={description ?? (parts.description || undefined)}
      className={cn(!showCloseButton && styles.noClose, className)}
    >
      {parts.body}
    </ArcDialogContent>
  );
}
function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(styles.header, className)}
      {...props}
    />
  );
}
function DialogFooter({
  className,
  children,
  showCloseButton = false,
  ...props
}: React.ComponentProps<'div'> & { showCloseButton?: boolean }) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(styles.footer, className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogClose asChild>
          <Button variant="outline">Close</Button>
        </DialogClose>
      )}
    </div>
  );
}
function DialogTitle(props: React.ComponentProps<typeof Primitive.Title>) {
  return <Primitive.Title data-slot="dialog-title" {...props} />;
}
function DialogDescription(
  props: React.ComponentProps<typeof Primitive.Description>,
) {
  return <Primitive.Description data-slot="dialog-description" {...props} />;
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
