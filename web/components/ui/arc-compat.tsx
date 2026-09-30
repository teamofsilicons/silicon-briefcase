'use client';

import * as React from 'react';

/** Read legacy composition slots without mounting duplicate accessible headings. */
export function nodeText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node))
    return nodeText(node.props.children);
  return '';
}

export function overlayParts(
  children: React.ReactNode,
  slots: {
    title: React.ElementType;
    description: React.ElementType;
    header: React.ElementType;
  },
) {
  let title = '';
  let description = '';
  function visit(nodes: React.ReactNode): React.ReactNode {
    return React.Children.map(nodes, (node) => {
      if (!React.isValidElement<{ children?: React.ReactNode }>(node))
        return node;
      if (node.type === slots.title) {
        title = nodeText(node.props.children);
        return null;
      }
      if (node.type === slots.description) {
        description = nodeText(node.props.children);
        return null;
      }
      if (node.type === slots.header || node.type === React.Fragment) {
        const remaining = visit(node.props.children);
        return React.Children.count(remaining)
          ? React.cloneElement(node, {}, remaining)
          : null;
      }
      return node;
    });
  }
  const body = visit(children);
  return { title, description, body };
}

/** Controlled overlays also restore focus when opened by an ordinary button. */
export function useOverlayFocusReturn({
  onOpenAutoFocus,
  onCloseAutoFocus,
}: {
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const opener = React.useRef<HTMLElement | null>(null);
  const surface = React.useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus(event: Event) {
      const active = document.activeElement;
      surface.current =
        event.target instanceof HTMLElement ? event.target : null;
      opener.current =
        active instanceof HTMLElement &&
        active !== document.body &&
        !surface.current?.contains(active)
          ? active
          : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus(event: Event) {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      const target = opener.current;
      if (
        !target?.isConnected ||
        target.closest('[inert]') ||
        target.matches(':disabled')
      )
        return;
      // A subsequently opened overlay may already own focus. Do not steal it.
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== target &&
        !surface.current?.contains(active)
      ) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      target.focus({ preventScroll: true });
    },
  };
}
