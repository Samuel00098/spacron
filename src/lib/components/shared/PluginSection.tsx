import { useState, type ReactNode } from 'react';

const paths: Record<string, string> = {
  popular: 'm12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9Z',
  google: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  developer: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  cloud: 'M7 18a5 5 0 1 1 .4-10A7 7 0 0 1 21 12a4 4 0 0 1-4 6Z',
  databases: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
  monitoring: 'M2 12h5l3-8 4 16 3-8h5',
  design: 'm4 15 12-12 5 5-12 12-6 1Zm9-9 5 5',
  productivity: 'M5 4h14v16H5zM8 12l3 3 5-6',
  sales: 'M4 19v-6m6 6V9m6 10V5m-14 15h19',
  payments: 'M3 5h18v14H3zM3 10h18M7 15h3',
  security: 'm12 3 8 3v6q-1 6-8 9-7-3-8-9V6Zm-3 9 2 2 4-4',
  docs: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  folder: 'M3 5h7l2 3h9v11H3z',
  archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4',
  marketplace: 'M3 10l2-6h14l2 6H3zm2 0v10h14V10m-9 10v-6h4v6',
  created: 'M12 4v16M4 12h16',
  other: 'm12 3 9 5v9l-9 5-9-5V8Zm0 10L3 8m9 5 9-5m-9 5v9',
};

// Keep disclosure choices when filtering temporarily removes a section.
export function usePluginSections(query: string) {
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  return (key: string, initial = false) => {
    const searching = Boolean(query.trim());
    const open = searching || (choices[key] ?? initial);
    return {
      open,
      onToggle: searching ? undefined : () => setChoices(prev => ({ ...prev, [key]: !open })),
    };
  };
}

export function PluginSection({ label, icon, count, open, onToggle, children, action }: {
  label: string;
  icon: string;
  count: number;
  open: boolean;
  onToggle?: () => void;
  children: ReactNode;
  action?: ReactNode;
}) {
  const heading = (
    <>
      <svg className="mcp-section-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={paths[icon] ?? paths.other} />
      </svg>
      <span className="mcp-section-label">{label}</span>
      <span className="mcp-group-count">{count}</span>
      {onToggle && (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={open ? 'm3 6 5 5 5-5' : 'm6 3 5 5-5 5'} />
        </svg>
      )}
    </>
  );
  return (
    <section className="mcp-catalog-group" aria-label={label}>
      <div className="mcp-section-head">
        <h4 className="mcp-catalog-group-title">
          {onToggle
            ? <button type="button" className="mcp-category-toggle" aria-expanded={open} onClick={onToggle}>{heading}</button>
            : <span className="mcp-category-toggle">{heading}</span>}
        </h4>
        {action}
      </div>
      {open && children}
    </section>
  );
}
