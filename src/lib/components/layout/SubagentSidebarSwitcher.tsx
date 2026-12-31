import { useEffect, useRef, useState } from 'react';
import { AgentBrandMark } from '$lib/components/shared/useAgentBrand';
import './SubagentSidebarSwitcher.css';

function formatElapsed(startedAt: number, completedAt?: number): string | null {
  if (!Number.isFinite(startedAt) || startedAt <= 0) return null;
  const seconds = Math.max(0, Math.round(((completedAt ?? Date.now()) - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem ? `${mins}m ${rem}s` : `${mins}m`;
}

export interface SubagentSidebarItem {
  id: string;
  title: string;
  agent?: string | null;
  status?: string;
  active: boolean;
  elapsed?: string | null;
  startedAt?: number;
  completedAt?: number;
}

export function SubagentSidebarSwitcher({
  items,
  onSelect,
  onClose,
}: {
  items: SubagentSidebarItem[];
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [, setTick] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  const hasLiveTimer = items.some((item) => item.startedAt != null && item.completedAt == null);

  useEffect(() => {
    if (!hasLiveTimer) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [hasLiveTimer]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (items.length === 0) return null;

  const isSelected = items.some((item) => item.active);
  const preview = items.slice(0, 3);
  const activeItem = items.find((item) => item.active) ?? items[0];
  const elapsedFor = (item: SubagentSidebarItem) =>
    item.elapsed ?? (item.startedAt != null ? formatElapsed(item.startedAt, item.completedAt) : null);
  const activeElapsed = elapsedFor(activeItem);

  return (
    <div ref={rootRef} className={`right-sidebar-tab subagent-switcher${isSelected ? ' active' : ''}`}>
      <button
        type="button"
        role="tab"
        aria-selected={isSelected}
        aria-expanded={open}
        aria-haspopup="menu"
        className="right-sidebar-tab-btn subagent-switcher-btn"
        onClick={() => setOpen((cur) => !cur)}
        title={items.length === 1 ? activeItem.title : `${items.length} subagents`}
      >
        <span className="subagent-switcher-stack" aria-hidden="true">
          {preview.map((item) => (
            <span className="subagent-switcher-icon" key={item.id}>
              <AgentBrandMark command={item.agent ?? 'agent'} name={null} />
            </span>
          ))}
        </span>
        <span className="right-sidebar-tab-title">
          {items.length === 1 ? activeItem.title : `${items.length} subagents`}
        </span>
        {items.length === 1 && activeElapsed && (
          <span className="subagent-switcher-time">{activeElapsed}</span>
        )}
      </button>

      {open && (
        <div className="subagent-switcher-menu" role="menu" aria-label="Subagents">
          {items.map((item) => {
            const elapsed = elapsedFor(item);
            return (
              <div key={item.id} className={`subagent-switcher-row${item.active ? ' active' : ''}`}>
                <button
                  type="button"
                  role="menuitem"
                  className="subagent-switcher-row-btn"
                  onClick={() => {
                    onSelect(item.id);
                    setOpen(false);
                  }}
                >
                  <span className="subagent-switcher-row-icon" aria-hidden="true">
                    <AgentBrandMark command={item.agent ?? 'agent'} name={null} />
                  </span>
                  <span className="subagent-switcher-row-title">{item.title}</span>
                  {item.status && (
                    <span className={`subagent-switcher-row-dot status-${item.status}`} aria-hidden="true" />
                  )}
                  {elapsed && (
                    <span className="subagent-switcher-row-time">{elapsed}</span>
                  )}
                </button>
                <button
                  type="button"
                  className="subagent-switcher-row-close"
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(item.id);
                  }}
                  aria-label={`Close ${item.title}`}
                  title={`Close ${item.title}`}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
