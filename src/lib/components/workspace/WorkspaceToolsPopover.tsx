import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

const MENU_EDGE_MARGIN = 12;

export interface WorkspaceToolItem {
  id: string;
  title: string;
  icon: ReactNode;
  active?: boolean;
  onClick: () => void;
}

export interface WorkspaceToolsPopoverProps {
  open: boolean;
  anchorRef: RefObject<HTMLButtonElement | null>;
  tools: WorkspaceToolItem[];
  onClose: () => void;
}

const TOOL_SUBTITLES: Record<string, string> = {
  tasks: 'Board, issues, PRs & actions',
  sketch: 'Draw & annotate canvas',
  library: 'Images across projects',
};

function toolDisplayName(tool: WorkspaceToolItem): string {
  // Strip any parenthetical shortcut hint from title (e.g. "Tasks (Ctrl+...)")
  const clean = tool.title.replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (clean) return clean;
  return tool.id.charAt(0).toUpperCase() + tool.id.slice(1);
}

export default function WorkspaceToolsPopover({
  open,
  anchorRef,
  tools,
  onClose,
}: WorkspaceToolsPopoverProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [style, setStyle] = useState<CSSProperties>({});

  const updatePlacement = useCallback(() => {
    const trigger = anchorRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight || rect.width === 0) {
      onClose();
      return;
    }
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const width = Math.min(252, viewportW - MENU_EDGE_MARGIN * 2);
    const sidebarEl = trigger.closest('.left-sidebar, .left-utility-panel');
    const anchorRight = sidebarEl ? sidebarEl.getBoundingClientRect().right : rect.right;
    const preferredLeft = anchorRight + 8;
    const left = preferredLeft + width + MENU_EDGE_MARGIN <= viewportW
      ? preferredLeft
      : Math.max(MENU_EDGE_MARGIN, rect.left - width - 8);
    const maxHeight = Math.max(120, Math.min(300, viewportH - MENU_EDGE_MARGIN * 2));
    const top = Math.max(MENU_EDGE_MARGIN, Math.min(rect.top, viewportH - maxHeight - MENU_EDGE_MARGIN));
    setStyle({ position: 'fixed', left, top, width, maxHeight });
  }, [anchorRef, onClose]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePlacement();
  }, [open, updatePlacement]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
      anchorRef.current?.focus();
    };
    const onViewport = (event: Event) => {
      if (event.type === 'scroll' && event.target instanceof Node && menuRef.current?.contains(event.target)) {
        return;
      }
      updatePlacement();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewport);
    window.addEventListener('scroll', onViewport, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewport);
      window.removeEventListener('scroll', onViewport, true);
    };
  }, [open, anchorRef, onClose, updatePlacement]);

  if (!open || !tools.length || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      className="new-chat-target-popover workspace-tools-popover"
      role="menu"
      aria-label="Workspace tools"
      style={style}
    >
      <div className="new-chat-target-header">Tools</div>
      <div className="new-chat-target-list">
        {tools.map((tool) => {
          const name = toolDisplayName(tool);
          const subtitle = TOOL_SUBTITLES[tool.id];
          return (
            <button
              key={tool.id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={Boolean(tool.active)}
              className={`new-chat-target-item workspace-tools-item${tool.active ? ' is-scoped' : ''}`}
              onClick={() => {
                onClose();
                tool.onClick();
              }}
            >
              <span className="new-chat-target-icon" aria-hidden="true">
                {tool.icon}
              </span>
              <span className="workspace-tools-copy">
                <span className="new-chat-target-name">{name}</span>
                {subtitle && <span className="workspace-tools-sub">{subtitle}</span>}
              </span>
              {tool.active && (
                <svg className="workspace-tools-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              )}
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
