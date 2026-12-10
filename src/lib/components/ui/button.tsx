import type { ComponentProps } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './cn';

const buttonVariants = cva('', {
  variants: {
    variant: {
      default: 'ui-button-primary',
      secondary: 'ui-button-secondary',
      destructive: 'ui-button-destructive',
      field: 'ui-button-field',
    },
  },
  defaultVariants: { variant: 'default' },
});

type ButtonSize = 'default' | 'sm' | 'lg' | 'field';

function Button({
  className,
  variant,
  size = 'default',
  asChild = false,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean; size?: ButtonSize }) {
  const Component = asChild ? Slot : 'button';

  return (
    <Component
      data-slot="button"
      data-size={size}
      className={cn(buttonVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Button };
