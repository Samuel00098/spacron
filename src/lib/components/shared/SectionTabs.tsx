import { useLayoutEffect, useRef, type ReactNode } from 'react';
import './SectionTabs.css';

interface Props<T extends string> {
  label: string;
  items: readonly { id: T; label: ReactNode }[];
  value: T;
  onChange: (id: T) => void;
}

export default function SectionTabs<T extends string>({ label, items, value, onChange }: Props<T>) {
  const strip = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);

  // Only move the strip. scrollIntoView can also scroll the surrounding settings page.
  useLayoutEffect(() => {
    const row = strip.current;
    const tab = selected.current;
    if (!row || !tab) return;
    const bounds = row.getBoundingClientRect();
    const rect = tab.getBoundingClientRect();
    if (rect.left < bounds.left) row.scrollLeft += rect.left - bounds.left - 4;
    else if (rect.right > bounds.right) row.scrollLeft += rect.right - bounds.right + 4;
  }, [value]);

  return (
    <div ref={strip} className="section-tabs" role="tablist" aria-label={label}>
      {items.map(({ id, label: text }, index) => (
        <button
          key={id}
          ref={id === value ? selected : undefined}
          type="button"
          className="agent-ok"
          role="tab"
          aria-selected={id === value}
          tabIndex={id === value ? 0 : -1}
          onClick={() => onChange(id)}
          onKeyDown={(event) => {
            const count = items.length;
            let next: number;
            switch (event.key) {
              case 'ArrowLeft': next = (index + count - 1) % count; break;
              case 'ArrowRight': next = (index + 1) % count; break;
              case 'Home': next = 0; break;
              case 'End': next = count - 1; break;
              default: return;
            }
            event.preventDefault();
            strip.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus({ preventScroll: true });
            onChange(items[next].id);
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
