'use client';

import {
  Badge as ArcBadge,
  type BadgeProps,
} from '@/registry/components/badge/badge';
import { cva } from 'class-variance-authority';

const badgeVariants = cva('', {
  variants: {
    variant: { default: '', secondary: '', destructive: '', outline: '' },
  },
  defaultVariants: { variant: 'default' },
});

function Badge({
  variant = 'default',
  tone,
  ...props
}: BadgeProps & {
  variant?: 'default' | 'secondary' | 'destructive' | 'outline';
}) {
  return (
    <ArcBadge
      data-slot="badge"
      {...props}
      tone={
        tone ??
        (variant === 'destructive'
          ? 'danger'
          : variant === 'default'
            ? 'info'
            : 'neutral')
      }
    />
  );
}

export { Badge, badgeVariants };
