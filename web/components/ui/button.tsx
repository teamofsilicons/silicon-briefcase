'use client';

import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { Button as ArcButton } from '@/registry/components/button/button';
import arc from '@/registry/components/button/button.module.css';
import styles from './arc-compat.module.css';
import { cn } from '@/lib/utils';

const buttonVariants = cva(arc.button, {
  variants: {
    variant: {
      default: arc.primary,
      outline: arc.secondary,
      secondary: arc.secondary,
      ghost: arc.ghost,
      destructive: arc.danger,
      link: cn(arc.ghost, styles.link),
    },
    size: {
      default: arc.md,
      xs: arc.sm,
      sm: arc.sm,
      lg: arc.lg,
      icon: cn(arc.md, styles.icon),
      'icon-xs': cn(arc.sm, styles.icon),
      'icon-sm': cn(arc.sm, styles.icon),
      'icon-lg': cn(arc.lg, styles.icon),
    },
  },
  defaultVariants: { variant: 'default', size: 'default' },
});

function Button({
  className,
  variant = 'default',
  size = 'default',
  render,
  loading,
  ...props
}: ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & { loading?: boolean }) {
  const arcVariant =
    variant === 'destructive'
      ? 'danger'
      : variant === 'default'
        ? 'primary'
        : variant === 'ghost' || variant === 'link'
          ? 'ghost'
          : 'secondary';
  const arcSize =
    size === 'lg' || size === 'icon-lg'
      ? 'lg'
      : size === 'sm' ||
          size === 'xs' ||
          size === 'icon-sm' ||
          size === 'icon-xs'
        ? 'sm'
        : 'md';
  return (
    <ButtonPrimitive
      {...props}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      render={
        render ?? (
          <ArcButton variant={arcVariant} size={arcSize} loading={loading} />
        )
      }
      className={(state) =>
        cn(
          render && buttonVariants({ variant, size }),
          size?.startsWith('icon') && styles.icon,
          variant === 'link' && styles.link,
          typeof className === 'function' ? className(state) : className,
        )
      }
    />
  );
}

export { Button, buttonVariants };
