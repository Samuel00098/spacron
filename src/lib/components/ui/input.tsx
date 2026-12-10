import type { ComponentProps } from 'react';

function Input({ type = 'text', ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      {...props}
    />
  );
}

export { Input };
