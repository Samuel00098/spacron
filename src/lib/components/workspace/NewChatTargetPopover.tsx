import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ProjectIconBadge } from '$lib/components/shared/ProjectIcons';
import { NoProjectGlyph, type ScopePopoverProject } from './ProjectsScopePopover';

const MENU_EDGE_MARGIN = 12;

export interface NewChatTargetPopoverProps {
  open: boolean;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  projects: ScopePopoverProject[];
  scopedProjectId?: string | null;
  onClose: () => void;
  onSelectNoProject: () => void;
  onSelectProject: (project: ScopePopoverProject) => void;
  onOpenAddProject?: () => void;
}

export default function NewChatTargetPopover({
  open,
  anchorRef,
  projects,
  scopedProjectId,
  onClose,
  onSelectNoProject,
  onSelectProject,
  onOpenAddProject,
}: NewChatTargetPopoverProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const [filterText, setFilterText] = useState('');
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
    const width = Math.min(268, viewportW - MENU_EDGE_MARGIN * 2);
    const sidebarEl = trigger.closest('.left-sidebar, .left-utility-panel');
    const anchorRight = sidebarEl ? sidebarEl.getBoundingClientRect().right : rect.right;
    const preferredLeft = anchorRight + 8;
    const left = preferredLeft + width + MENU_EDGE_MARGIN <= viewportW
      ? preferredLeft
      : Math.max(MENU_EDGE_MARGIN, rect.left - width - 8);
    const maxHeight = Math.max(0, Math.min(360, viewportH - MENU_EDGE_MARGIN * 2));
    const top = Math.max(MENU_EDGE_MARGIN, Math.min(rect.top, viewportH - maxHeight - MENU_EDGE_MARGIN));
    setStyle({ position: 'fixed', boxSizing: 'border-box', left, top, width, maxHeight });
  }, [anchorRef, onClose]);

  useLayoutEffect(() => {
    if (!open) {
      setFilterText('');
      return;
    }
    updatePlacement();
    const raf = window.requestAnimationFrame(() => filterRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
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

  const filteredProjects = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q));
  }, [projects, filterText]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      className="new-chat-target-popover"
      role="menu"
      aria-label="New thread location"
      style={style}
    >
      <div className="new-chat-target-header">New thread in…</div>
      {projects.length > 5 && (
        <div className="new-chat-target-search">
          <input
            ref={filterRef}
            type="text"
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            placeholder="Filter projects…"
            aria-label="Filter projects"
          />
        </div>
      )}
      <div className="new-chat-target-list">
        {!filterText.trim() && (
          <button
            type="button"
            role="menuitem"
            className="new-chat-target-item"
            onClick={() => {
              onClose();
              onSelectNoProject();
            }}
          >
            <span className="new-chat-target-icon">
              <NoProjectGlyph size={14} />
            </span>
            <span className="new-chat-target-name">No Project</span>
            <span className="new-chat-target-hint">Scratch</span>
          </button>
        )}
        {!filterText.trim() && filteredProjects.length > 0 && (
          <div className="new-chat-target-divider" />
        )}
        {filteredProjects.map((project) => (
          <button
            key={`${project.workspaceId}:${project.path}`}
            type="button"
            role="menuitem"
            className={`new-chat-target-item${scopedProjectId && project.projectId === scopedProjectId ? ' is-scoped' : ''}`}
            title={project.path || project.name}
            onClick={() => {
              onClose();
              onSelectProject(project);
            }}
          >
            <span className="new-chat-target-icon">
              <ProjectIconBadge icon={project.icon} size={15} />
            </span>
            <span className="new-chat-target-name">{project.name}</span>
            {scopedProjectId && project.projectId === scopedProjectId && (
              <span className="new-chat-target-hint">Filtered</span>
            )}
          </button>
        ))}
        {filterText.trim() && filteredProjects.length === 0 && (
          <div className="new-chat-target-empty">No projects match "{filterText}"</div>
        )}
      </div>
      {onOpenAddProject && (
        <div className="new-chat-target-footer">
          <button
            type="button"
            role="menuitem"
            className="new-chat-target-add"
            onClick={() => {
              onClose();
              onOpenAddProject();
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span>Open project folder…</span>
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}
