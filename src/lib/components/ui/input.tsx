import type { ComponentProps } from 'react';
import { cn } from './cn';

function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn('box-border h-9 w-full min-w-0 px-3 py-1 text-sm disabled:opacity-50', className)}
      {...props}
    />
  );
}

export { Input };
