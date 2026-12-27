import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { get } from '$lib/stores/storeCompat';
import { isHtmlPath } from '$lib/stores/editor';
import type { FileNode as FileNodeType } from '$lib/types/explorer';
import EmptyWorkspace from './EmptyWorkspace.tsx';
import FileIcon from './FileIcon.tsx';
import FileNode from './FileNode.tsx';
import {
  cancelCreate,
  cancelRename,
  confirmCreate,
  confirmRename,
  contextMenu,
  creatingPath,
  creatingType,
  creatingValue,
  deletePaths,
  getCreateTarget,
  hideContextMenu,
  loadRootDirectory,
  loadingProjectRoots,
  projectRootNodes,
  renamingPath,
  selectedExplorerTargets,
  startCreate,
  startRename,
} from '$lib/stores/explorer';
import { activeProject } from '$lib/stores/workspace';
import { clearViewedWorktree, viewedWorktreeByProject } from '$lib/stores/worktreeView';
import { createTerminalSession } from '$lib/stores/terminal';
import { useStore } from '$lib/react/useStore';
import './FileExplorer.css';

function FilePlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <polyline points="14,2 14,8 20,8" />
      <line x1="12" y1="18" x2="12" y2="12" />
      <line x1="9" y1="15" x2="15" y2="15" />
    </svg>
  );
}

function FolderPlusIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" />
      <line x1="12" y1="11" x2="12" y2="17" />
      <line x1="9" y1="14" x2="15" y2="14" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <polyline points="23,4 23,10 17,10" />
      <path d="M20.49 15a9 9 0 11-2.12-9.36L23 10" />
    </svg>
  );
}

function RenameIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
      <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
    </svg>
  );
}

function DeleteIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <polyline points="3,6 5,6 21,6" />
      <path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2" />
    </svg>
  );
}

function TerminalIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </svg>
  );
}

function PreviewIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function filterTreeNodes(nodes: FileNodeType[], query: string): FileNodeType[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const out: FileNodeType[] = [];
  for (const node of nodes) {
    const nameMatch = node.entry.name.toLowerCase().includes(q);
    if (node.entry.is_dir && node.children?.length) {
      const filteredChildren = filterTreeNodes(node.children, q);
      if (nameMatch || filteredChildren.length > 0) {
        out.push({
          ...node,
          expanded: filteredChildren.length > 0 ? true : node.expanded,
          children: filteredChildren.length > 0 ? filteredChildren : node.children,
        });
      }
    } else if (nameMatch) {
      out.push(node);
    }
  }
  return out;
}

export default function FileExplorer({ rootOverride = null, noProject = false }: {
  rootOverride?: string | null;
  /** A no-project chat: show only its own folder, never the active project's. */
  noProject?: boolean;
} = {}) {
  const menu = useStore(contextMenu);
  const project = useStore(activeProject);
  const allViewedWorktrees = useStore(viewedWorktreeByProject);
  const viewedWorktree = !rootOverride && !noProject && project ? allViewedWorktrees[project.id] ?? null : null;
  const effectiveRoot = rootOverride || (noProject ? null : viewedWorktree?.path || project?.root_path) || null;
  const rootNodesByPath = useStore(projectRootNodes);
  const loadingRoots = useStore(loadingProjectRoots);
  const createPath = useStore(creatingPath);
  const createType = useStore(creatingType);
  const createValue = useStore(creatingValue);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const rootChildren = effectiveRoot ? rootNodesByPath.get(effectiveRoot) ?? [] : [];
  const rootLoading = effectiveRoot ? loadingRoots.has(effectiveRoot) : false;
  const [filterQuery, setFilterQuery] = useState('');
  const rootLabel = effectiveRoot ? effectiveRoot.split(/[\\/]/).filter(Boolean).pop() ?? 'Files' : 'Files';
  const visibleChildren = useMemo(
    () => filterTreeNodes(rootChildren, filterQuery),
    [rootChildren, filterQuery],
  );


  function handleContextAction(action: string) {
    const { path, isDir } = menu;
    hideContextMenu();

    switch (action) {
      case 'new-file':
        startCreate(path, 'file');
        break;
      case 'new-dir':
        startCreate(path, 'dir');
        break;
      case 'rename':
        startRename(path);
        break;
      case 'delete': {
        const targets = selectedExplorerTargets(visibleChildren);
        const list = targets.includes(path) ? targets : [];
        if (list.length === 0) break;
        const label = list.length === 1
          ? `${isDir ? 'folder' : 'file'} "${list[0].split(/[\\/]/).pop()}"`
          : `${list.length} items`;
        if (confirm(`Delete ${label}?`)) {
          void deletePaths(list);
        }
        break;
      }
      case 'open-terminal': {
        const cwd = isDir ? path : path.split(/[\\/]/).slice(0, -1).join('/');
        void createTerminalSession(cwd);
        break;
      }
      case 'preview-file': {
        void import('$lib/stores/preview').then(({ previewLocalFile }) => {
          previewLocalFile(path);
        });
        break;
      }
    }
  }

  function startNewFile() {
    const target = getCreateTarget(effectiveRoot);
    if (target) startCreate(target, 'file');
  }

  function startNewDir() {
    const target = getCreateTarget(effectiveRoot);
    if (target) startCreate(target, 'dir');
  }

  function refreshExplorer() {
    if (effectiveRoot) void loadRootDirectory(effectiveRoot);
  }

  useLayoutEffect(() => {
    // Inline operations and the context menu belong to the previous tree.
    cancelCreate();
    cancelRename();
    hideContextMenu();
  }, [effectiveRoot]);

  const rootNodesRef = useRef(rootNodesByPath);
  rootNodesRef.current = rootNodesByPath;

  useEffect(() => {
    if (effectiveRoot) {
      // Always refresh when switching roots (e.g. main checkout <-> worktree)
      // so the tree immediately reflects the selected worktree's files on disk.
      void loadRootDirectory(effectiveRoot, rootNodesRef.current.has(effectiveRoot));
    }
  }, [effectiveRoot]);

  // Instant updates: watch the active root and refresh the moment
  // anything changes on disk (an agent editing a file, a new file, a rename…).
  // The refresh is silent (skipLoading) so it never flashes; unchanged rows keep
  // their identity via FileNode's memo, so only what actually changed re-renders.
  useEffect(() => {
    if (!effectiveRoot) return;
    const root = effectiveRoot;
    let debounceTimer: number | null = null;
    let dirtyWhileHidden = false;
    const runSilent = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        dirtyWhileHidden = true;
        return;
      }
      void loadRootDirectory(root, true);
    };
    const scheduleRefresh = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        dirtyWhileHidden = true;
        return;
      }
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        runSilent();
      }, 250);
    };
    const onVisibility = () => {
      if (!document.hidden && dirtyWhileHidden) {
        dirtyWhileHidden = false;
        void loadRootDirectory(root, true);
      }
    };
    void invoke('start_fs_watch', { path: root }).catch(() => {});
    const unlisten = listen<string>('fs-change', (event) => {
      if (event.payload === root) {
        scheduleRefresh();
      }
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    const interval = setInterval(() => {
      runSilent();
    }, 15000);
    return () => {
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      void invoke('stop_fs_watch', { path: root }).catch(() => {});
      void unlisten.then((fn) => fn());
    };
  }, [effectiveRoot]);

  useEffect(() => {
    function handleKeydown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        cancelCreate();
        cancelRename();
        hideContextMenu();
      }
      if (event.key === 'Enter') {
        if (get(creatingPath) !== null) void confirmCreate();
        if (get(renamingPath)) void confirmRename();
      }
      if (event.key === 'Delete') {
        const target = event.target as HTMLElement | null;
        if (!target || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
        if (!target.closest('.file-explorer')) return;
        if (get(renamingPath) || get(creatingPath) !== null) return;
        const targets = selectedExplorerTargets(visibleChildren);
        if (targets.length === 0) return;
        event.preventDefault();
        const label = targets.length === 1 ? `"${targets[0].split(/[\\/]/).pop()}"` : `${targets.length} items`;
        if (confirm(`Delete ${label}?`)) void deletePaths(targets);
      }
    }

    function handleMouseDown(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (!target) return;

      if (get(contextMenu).visible && contextMenuRef.current && !contextMenuRef.current.contains(target)) {
        hideContextMenu();
      }

      if (get(creatingPath) !== null && !target.closest('.create-input')) {
        cancelCreate();
      }

      if (get(renamingPath) && !target.closest('.rename-input')) {
        cancelRename();
      }
    }

    window.addEventListener('keydown', handleKeydown);
    window.addEventListener('mousedown', handleMouseDown);
    return () => {
      window.removeEventListener('keydown', handleKeydown);
      window.removeEventListener('mousedown', handleMouseDown);
    };
  }, [visibleChildren]);

  return (
    <div className="file-explorer">
      {effectiveRoot && (
        <div className="explorer-header">
          <button className="header-btn" onClick={refreshExplorer} title="Refresh" aria-label="Refresh">
            <RefreshIcon />
          </button>
          <input
            type="text"
            className="explorer-filter-input"
            placeholder="Search files"
            value={filterQuery}
            onChange={(event) => setFilterQuery(event.target.value)}
            aria-label="Search files"
          />
          {filterQuery && (
            <button
              type="button"
              className="explorer-filter-clear"
              onClick={() => setFilterQuery('')}
              title="Clear search"
              aria-label="Clear search"
            >
              <CloseIcon />
            </button>
          )}
          <div className="explorer-header-actions">
            <button className="header-btn" onClick={startNewFile} title="New File" aria-label="New File">
              <FilePlusIcon />
            </button>
            <button className="header-btn" onClick={startNewDir} title="New Folder" aria-label="New Folder">
              <FolderPlusIcon />
            </button>
          </div>
        </div>
      )}

      {viewedWorktree && project && (
        <div className="explorer-worktree-bar" title={viewedWorktree.path}>
          <svg
            className="explorer-worktree-icon"
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <line x1="6" y1="3" x2="6" y2="15" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
            <path d="M18 9a9 9 0 0 1-9 9" />
          </svg>
          <span className="explorer-worktree-branch">{viewedWorktree.branch}</span>
          <button
            type="button"
            className="explorer-worktree-reset"
            onClick={() => clearViewedWorktree(project.id)}
            title="Switch Files & Changes back to main checkout"
          >
            Main
          </button>
        </div>
      )}

      <div className="explorer-content">
        {effectiveRoot ? (
          <div className="root-list" role="tree">
            <section className="root-section">
              {createPath === effectiveRoot && (
                <div className="create-input" style={{ paddingLeft: 24 }}>
                  <FileIcon name={createValue} isDir={createType === 'dir'} />
                  <input
                    type="text"
                    placeholder={createType === 'file' ? 'filename.ts' : 'folder-name'}
                    value={createValue}
                    onChange={(event) => creatingValue.set(event.target.value)}
                    autoFocus
                    onBlur={cancelCreate}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void confirmCreate();
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        cancelCreate();
                      }
                    }}
                  />
                </div>
              )}

              {rootLoading ? (
                <div className="tree-loading">
                  <span className="loading-spinner"></span>
                  <span>Loading files...</span>
                </div>
              ) : visibleChildren.length > 0 ? (
                <div className="root-children">
                  {visibleChildren.map((node) => <FileNode key={node.entry.path} node={node} />)}
                </div>
              ) : filterQuery ? (
                <div className="tree-empty">
                  <p>No files match &ldquo;{filterQuery}&rdquo;</p>
                  <button type="button" className="tree-empty-clear" onClick={() => setFilterQuery('')}>
                    Clear filter
                  </button>
                </div>
              ) : (
                <div className="tree-empty">
                  <p>No files found</p>
                </div>
              )}
            </section>
          </div>
        ) : noProject ? (
          <div className="tree-empty">
            <p>This chat has no files yet</p>
          </div>
        ) : (
          <EmptyWorkspace />
        )}
      </div>

      {menu.visible && createPortal(
        <div
          ref={contextMenuRef}
          className="context-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseLeave={hideContextMenu}
        >
          {menu.isDir && (
            <>
              <button className="context-item" onClick={() => handleContextAction('new-file')}>
                <FilePlusIcon />
                New File
              </button>
              <button className="context-item" onClick={() => handleContextAction('new-dir')}>
                <FolderPlusIcon />
                New Folder
              </button>
            </>
          )}
          <button className="context-item" onClick={() => handleContextAction('rename')}>
            <RenameIcon />
            Rename
          </button>
          <button className="context-item" onClick={() => handleContextAction('open-terminal')}>
            <TerminalIcon />
            Open in Terminal
          </button>
          {!menu.isDir && isHtmlPath(menu.path) && (
            <button className="context-item" onClick={() => handleContextAction('preview-file')}>
              <PreviewIcon />
              Preview in Panel
            </button>
          )}
          <button className="context-item danger" onClick={() => handleContextAction('delete')}>
            <DeleteIcon />
            Delete
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
