import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ProjectIconBadge } from '$lib/components/shared/ProjectIcons';
import PinIcon from '$lib/components/shared/PinIcon';
import { normalizeProjectPath } from './projectListPrefs';

export const NO_PROJECT_SCOPE = '__no_project__';

export interface ScopePopoverProject {
  workspaceId: string;
  projectId: string | null;
  name: string;
  path: string;
  icon: string | null;
  isActive: boolean;
  isPinned: boolean;
  chatCount: number;
}

export interface ProjectsScopePopoverProps {
  open: boolean;
  position: { left: number; top: number } | null;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  projects: ScopePopoverProject[];
  hiddenProjects: { workspaceId: string; name: string; path: string }[];
  noProjectChatCount: number;
  selectedScopes: readonly string[];
  groupByProject: boolean;
  onClose: () => void;
  onSelectScope: (scopeId: string | null, multi: boolean) => void;
  onToggleGroupByProject: () => void;
  onNewProjectChat: (project: ScopePopoverProject) => void;
  onNewNoProjectChat: () => void;
  onOpenProjectWorkspace: (project: ScopePopoverProject) => void;
  onTogglePinProject: (path: string, pinned: boolean) => void;
  onRenameProject: (project: ScopePopoverProject, nextName: string) => void;
  onCreateWorktree: (project: ScopePopoverProject) => void;
  onCopyPath: (path: string) => void;
  onHideProject: (path: string) => void;
  onUnhideProject: (path: string) => void;
  onUnhideAllProjects: () => void;
  onRemoveProject: (project: ScopePopoverProject) => void;
  onChooseSource: (source: 'new' | 'folder' | 'git') => void;
}

export function NoProjectGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="8.5" strokeDasharray="3.5 3.5" />
    </svg>
  );
}

export default function ProjectsScopePopover({
  open,
  position,
  anchorRef,
  projects,
  hiddenProjects,
  noProjectChatCount,
  selectedScopes,
  groupByProject,
  onClose,
  onSelectScope,
  onToggleGroupByProject,
  onNewProjectChat,
  onNewNoProjectChat,
  onOpenProjectWorkspace,
  onTogglePinProject,
  onRenameProject,
  onCreateWorktree,
  onCopyPath,
  onHideProject,
  onUnhideProject,
  onUnhideAllProjects,
  onRemoveProject,
  onChooseSource,
}: ProjectsScopePopoverProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const [filterText, setFilterText] = useState('');
  const [expandedActionPath, setExpandedActionPath] = useState<string | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renamingName, setRenamingName] = useState('');
  const [showHidden, setShowHidden] = useState(false);

  useEffect(() => {
    if (!open) {
      setFilterText('');
      setExpandedActionPath(null);
      setRenamingPath(null);
      setShowHidden(false);
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (renamingPath) {
          setRenamingPath(null);
        } else if (expandedActionPath) {
          setExpandedActionPath(null);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, anchorRef, onClose, renamingPath, expandedActionPath]);

  const query = filterText.trim().toLowerCase();
  const filteredProjects = useMemo(() => {
    if (!query) return projects;
    return projects.filter(
      (project) => project.name.toLowerCase().includes(query) || project.path.toLowerCase().includes(query),
    );
  }, [projects, query]);

  if (!open || !position || typeof document === 'undefined') return null;

  const isAllSelected = selectedScopes.length === 0;
  const isNoProjectSelected = selectedScopes.includes(NO_PROJECT_SCOPE);
  const maxHeight = Math.max(260, Math.min(540, window.innerHeight - position.top - 14));

  function scopeKeyOf(project: ScopePopoverProject): string {
    return project.projectId || `path:${normalizeProjectPath(project.path)}`;
  }

  return createPortal(
    <div
      ref={menuRef}
      className="projects-scope-popover"
      role="dialog"
      aria-label="Projects and chat scope"
      style={{ left: position.left, top: position.top, maxHeight }}
    >
      <div className="projects-scope-top">
        <div className="projects-scope-search">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            ref={searchInputRef}
            type="text"
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            placeholder="Filter projects…"
            aria-label="Filter projects"
          />
          {filterText && (
            <button
              type="button"
              className="projects-scope-search-clear"
              onClick={() => setFilterText('')}
              aria-label="Clear filter"
            >
              ×
            </button>
          )}
        </div>
        <button
          type="button"
          className={`projects-scope-group-toggle${groupByProject ? ' active' : ''}`}
          aria-pressed={groupByProject}
          onClick={onToggleGroupByProject}
          title={groupByProject ? 'Switch to flat chat inbox' : 'Group active chats by project'}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
          </svg>
          <span>Group</span>
        </button>
      </div>

      <div className="projects-scope-list">
        {!query && (
          <>
            <button
              type="button"
              className={`projects-scope-row${isAllSelected ? ' selected' : ''}`}
              onClick={() => {
                onSelectScope(null, false);
                onClose();
              }}
            >
              <span className="projects-scope-row-icon" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" rx="1.5" />
                  <rect x="14" y="3" width="7" height="7" rx="1.5" />
                  <rect x="3" y="14" width="7" height="7" rx="1.5" />
                  <rect x="14" y="14" width="7" height="7" rx="1.5" />
                </svg>
              </span>
              <span className="projects-scope-row-label">All projects</span>
              {isAllSelected && (
                <span className="projects-scope-check" aria-hidden="true">✓</span>
              )}
            </button>

            <div className={`projects-scope-item${isNoProjectSelected ? ' selected' : ''}`}>
              <button
                type="button"
                className="projects-scope-row"
                onClick={(event) => {
                  onSelectScope(NO_PROJECT_SCOPE, event.shiftKey);
                  if (!event.shiftKey) onClose();
                }}
                title="Show only No Project chats (Shift+click to multi-select)"
              >
                <span className="projects-scope-row-icon">
                  <NoProjectGlyph size={14} />
                </span>
                <span className="projects-scope-row-label">No Project</span>
                {noProjectChatCount > 0 && (
                  <span className="projects-scope-count">{noProjectChatCount}</span>
                )}
                {isNoProjectSelected && (
                  <span className="projects-scope-check" aria-hidden="true">✓</span>
                )}
              </button>
              <div className="projects-scope-row-actions">
                <button
                  type="button"
                  title="New No Project chat"
                  aria-label="New No Project chat"
                  onClick={() => {
                    onNewNoProjectChat();
                    onClose();
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              </div>
            </div>

            {projects.length > 0 && <div className="projects-scope-divider" />}
          </>
        )}

        {filteredProjects.length === 0 ? (
          <div className="projects-scope-empty">
            {query ? `No projects match "${filterText}"` : 'No projects yet. Add one below.'}
          </div>
        ) : (
          filteredProjects.map((project) => {
            const key = scopeKeyOf(project);
            const selected = selectedScopes.includes(key);
            const actionsOpen = expandedActionPath === project.path && Boolean(project.path);
            const isRenaming = renamingPath === project.path && Boolean(project.path);

            return (
              <div key={`${project.workspaceId}:${project.path}`} className={`projects-scope-item${selected ? ' selected' : ''}`}>
                <div className="projects-scope-item-main">
                  {isRenaming ? (
                    <div className="projects-scope-rename-wrap">
                      <ProjectIconBadge icon={project.icon} size={15} />
                      <input
                        ref={renameInputRef}
                        className="projects-scope-rename-input"
                        value={renamingName}
                        maxLength={255}
                        onChange={(event) => setRenamingName(event.target.value)}
                        onBlur={(event) => {
                          const next = event.currentTarget.value.trim();
                          setRenamingPath(null);
                          if (next && next !== project.name) onRenameProject(project, next);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                          if (event.key === 'Escape') {
                            event.stopPropagation();
                            setRenamingPath(null);
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="projects-scope-row"
                      onClick={(event) => {
                        onSelectScope(key, event.shiftKey);
                        if (!event.shiftKey) onClose();
                      }}
                      title={`${project.name}${project.path ? `\n${project.path}` : ''}\nClick to filter · Shift+click to multi-select`}
                    >
                      <span className="projects-scope-row-icon">
                        <ProjectIconBadge icon={project.icon} size={15} />
                      </span>
                      <span className="projects-scope-row-label">{project.name}</span>
                      {project.isPinned && <PinIcon variant="mark" size={11} label="Pinned" />}
                      {project.chatCount > 0 && (
                        <span className="projects-scope-count">{project.chatCount}</span>
                      )}
                      {selected && (
                        <span className="projects-scope-check" aria-hidden="true">✓</span>
                      )}
                    </button>
                  )}

                  {!isRenaming && (
                    <div className="projects-scope-row-actions">
                      <button
                        type="button"
                        title={`New chat in ${project.name}`}
                        aria-label={`New chat in ${project.name}`}
                        onClick={() => {
                          onNewProjectChat(project);
                          onClose();
                        }}
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                          <path d="M12 5v14M5 12h14" />
                        </svg>
                      </button>
                      {project.path && (
                        <button
                          type="button"
                          className={project.isPinned ? 'active' : ''}
                          title={project.isPinned ? 'Unpin project' : 'Pin project'}
                          aria-label={`${project.isPinned ? 'Unpin' : 'Pin'} ${project.name}`}
                          onClick={() => onTogglePinProject(project.path, !project.isPinned)}
                        >
                          <PinIcon variant={project.isPinned ? 'off' : 'plain'} size={11} />
                        </button>
                      )}
                      <button
                        type="button"
                        className={actionsOpen ? 'active' : ''}
                        title="Project actions"
                        aria-label={`Actions for ${project.name}`}
                        aria-expanded={actionsOpen}
                        onClick={() => setExpandedActionPath(actionsOpen ? null : project.path)}
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <circle cx="12" cy="5" r="2" />
                          <circle cx="12" cy="12" r="2" />
                          <circle cx="12" cy="19" r="2" />
                        </svg>
                      </button>
                    </div>
                  )}
                </div>

                {actionsOpen && (
                  <div className="projects-scope-subactions">
                    <button
                      type="button"
                      onClick={() => {
                        onOpenProjectWorkspace(project);
                        onClose();
                      }}
                    >
                      Open workspace
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setExpandedActionPath(null);
                        setRenamingPath(project.path);
                        setRenamingName(project.name);
                        window.setTimeout(() => renameInputRef.current?.select(), 0);
                      }}
                    >
                      Rename
                    </button>
                    {project.projectId && (
                      <button
                        type="button"
                        onClick={() => {
                          onCreateWorktree(project);
                          onClose();
                        }}
                      >
                        New worktree
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onCopyPath(project.path);
                        setExpandedActionPath(null);
                      }}
                    >
                      Copy path
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onHideProject(project.path);
                        setExpandedActionPath(null);
                      }}
                    >
                      Hide
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => {
                        onRemoveProject(project);
                        setExpandedActionPath(null);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}

        {hiddenProjects.length > 0 && !query && (
          <div className="projects-scope-hidden-section">
            <button
              type="button"
              className="projects-scope-hidden-toggle"
              aria-expanded={showHidden}
              onClick={() => setShowHidden((v) => !v)}
            >
              <span>Hidden projects ({hiddenProjects.length})</span>
              <span aria-hidden="true">{showHidden ? '▾' : '▸'}</span>
            </button>
            {showHidden && (
              <div className="projects-scope-hidden-list">
                {hiddenProjects.map((hp) => (
                  <button
                    key={`${hp.workspaceId}:${hp.path}`}
                    type="button"
                    className="projects-scope-hidden-item"
                    onClick={() => onUnhideProject(hp.path)}
                    title={`Unhide ${hp.path}`}
                  >
                    <span>Unhide {hp.name}</span>
                  </button>
                ))}
                {hiddenProjects.length > 1 && (
                  <button
                    type="button"
                    className="projects-scope-hidden-item"
                    onClick={onUnhideAllProjects}
                  >
                    <span>Unhide all</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="projects-scope-footer">
        <span className="projects-scope-footer-label">Add project</span>
        <div className="projects-scope-footer-actions">
          <button type="button" onClick={() => onChooseSource('new')}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
              <path d="M12 10v6M9 13h6" />
            </svg>
            <span>New</span>
          </button>
          <button type="button" onClick={() => onChooseSource('folder')}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
            </svg>
            <span>Folder</span>
          </button>
          <button type="button" onClick={() => onChooseSource('git')}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 2.5a9.5 9.5 0 0 0-3 18.5v-2.2c-2.4.5-2.9-1-2.9-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.2 1.8.9 2.3.7.1-.5.3-.9.5-1.1-1.9-.2-3.9-.9-3.9-4.2 0-.9.3-1.6.8-2.2-.1-.2-.3-1.1.1-2.2 0 0 .7-.2 2.3.8a8 8 0 0 1 4.2 0c1.6-1 2.3-.8 2.3-.8.4 1.1.2 2 .1 2.2.5.6.8 1.3.8 2.2 0 3.3-2 4-3.9 4.2.3.3.5.7.5 1.4V21A9.5 9.5 0 0 0 12 2.5Z" />
            </svg>
            <span>Git</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
