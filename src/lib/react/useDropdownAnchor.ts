import { useId } from 'react';

export function useDropdownAnchor() {
  const id = useId();
  return typeof CSS !== 'undefined' && CSS.supports('top', 'anchor(bottom)')
    ? `--dropdown-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`
    : undefined;
}
