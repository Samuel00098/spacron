import { useMemo, useState } from 'react';
import { get } from '$lib/stores/storeCompat';
import { useStore } from '$lib/react/useStore';
import { showToast } from '$lib/stores/notification';
import { activeProjectId, openProjectByPath, projects, recentWorkspaces, switchToProject } from '$lib/stores/workspace';
import { allProjectSettings, isProjectHidden, projectConfigFor } from '$lib/stores/projectSettings';
import { showProjectListChat } from '$lib/stores/chatNavigation';
import { moveChatToProject } from '$lib/services/structured-chat/standalone-structured';
import { HIDDEN_PROJECTS_KEY, loadPathSet, normalizeProjectPath } from './projectListPrefs';

interface Target {
  id: string | null;
  name: string;
  root_path: string;
}

function getFilename(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || path;
}

/**
 * Inline "Move to project" picker under a standalone chat row: lists only the
 * folders currently open as projects in the sidebar, styled to match app menus.
 */
export default function MoveChatPicker({ recordId, currentProjectId, onClose, onMoved }: {
  recordId: string;
  /** The project the chat is in now, left out of the list; null for a standalone chat. */
  currentProjectId: string | null;
  onClose: () => void;
  /** Runs once the chat has moved, before it opens in its new project. */
  onMoved?: () => void;
}) {
  const projectsMap = useStore(projects);
  const workspaces = useStore(recentWorkspaces);
  const configs = useStore(allProjectSettings);
  const [movingPath, setMovingPath] = useState<string | null>(null);

  const targets = useMemo(() => {
    const legacyHidden = loadPathSet(HIDDEN_PROJECTS_KEY);
    const byPath = new Map<string, { id: string; name: string; root_path: string }>();
    for (const project of projectsMap.values()) {
      byPath.set(normalizeProjectPath(project.root_path), project);
    }

    const seen = new Set<string>();
    const list: Target[] = [];

    for (const ws of workspaces) {
      const paths = ws.project_paths ?? [];
      for (const path of paths) {
        if (!path) continue;
        const norm = normalizeProjectPath(path);
        if (seen.has(norm)) continue;
        seen.add(norm);
        const loaded = byPath.get(norm) ?? null;
        if (loaded && loaded.id === currentProjectId) continue;
        if (isProjectHidden(configs, path, loaded?.id, legacyHidden.has(norm))) continue;
        const fallbackName = paths.length > 1 ? getFilename(path) : (ws.name || getFilename(path));
        const name = projectConfigFor(configs, path, loaded?.id).displayName || loaded?.name || fallbackName;
        list.push({ id: loaded?.id ?? null, name, root_path: path });
      }
    }

    return list;
  }, [projectsMap, workspaces, configs, currentProjectId]);

  async function moveTo(target: Target) {
    if (movingPath) return;
    setMovingPath(target.root_path);
    try {
      let projectId = target.id;
      if (!projectId || !get(projects).has(projectId)) {
        await openProjectByPath(target.root_path);
        const norm = normalizeProjectPath(target.root_path);
        const found = [...get(projects).values()].find((entry) => normalizeProjectPath(entry.root_path) === norm);
        projectId = found?.id ?? get(activeProjectId);
      }
      if (!projectId) {
        showToast('Could not open that project.', 'error');
        return;
      }
      const error = await moveChatToProject(recordId, {
        id: projectId,
        name: target.name,
        root_path: target.root_path,
      });
      if (error) {
        showToast(error, 'error');
        return;
      }
      onClose();
      onMoved?.();
      showToast(`Moved the chat to ${target.name}. The agent there gets the conversation so far.`, 'success');
      if (get(activeProjectId) !== projectId && get(projects).has(projectId)) {
        await switchToProject(projectId);
      }
      showProjectListChat(projectId, recordId);
    } finally {
      setMovingPath(null);
    }
  }

  return (
    <div className="project-list-chat-move" role="menu" aria-label="Move to project">
      <div className="project-list-chat-move-header">
        <span>Move to project</span>
        <button
          type="button"
          className="project-list-chat-move-close"
          aria-label="Cancel move"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {targets.length === 0 ? (
        <div className="project-list-chat-move-empty">No open projects.</div>
      ) : (
        <div className="project-list-chat-move-list">
          {targets.map((target) => {
            const isMoving = movingPath === target.root_path;
            return (
              <button
                key={target.root_path}
                type="button"
                role="menuitem"
                className="project-list-chat-move-item"
                title={target.root_path}
                disabled={movingPath !== null}
                onClick={() => void moveTo(target)}
              >
                <svg className="project-list-chat-move-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 7h6l2 2h10v10H3z" />
                </svg>
                <span className="project-list-chat-move-label">
                  {isMoving ? `Moving to ${target.name}…` : target.name}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
