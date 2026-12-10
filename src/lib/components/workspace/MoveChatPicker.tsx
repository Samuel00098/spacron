import { useEffect, useState } from 'react';
import { get } from '$lib/stores/storeCompat';
import { showToast } from '$lib/stores/notification';
import { activeProjectId, openProjectByPath, projects, switchToProject } from '$lib/stores/workspace';
import { showProjectListChat } from '$lib/stores/chatNavigation';
import { moveChatToProject } from '$lib/services/structured-chat/standalone-structured';
import type { RecentProject } from '$lib/types/workspace';

type Target = Pick<RecentProject, 'id' | 'name' | 'root_path'>;

/** The projects a chat can move to: the open ones first, then the recent ones. */
async function loadTargets(): Promise<Target[]> {
  const byId = new Map<string, Target>();
  for (const project of get(projects).values()) byId.set(project.id, project);
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    for (const recent of await invoke<RecentProject[]>('workspace_get_recent')) {
      if (!byId.has(recent.id)) byId.set(recent.id, recent);
    }
  } catch {
    /* backend unavailable: the open projects still list */
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Open the moved chat over its new project. */
async function openMovedChat(target: Target, recordId: string): Promise<void> {
  if (get(activeProjectId) !== target.id) {
    if (get(projects).has(target.id)) await switchToProject(target.id);
    else await openProjectByPath(target.root_path);
  }
  const projectId = get(activeProjectId) ?? target.id;
  showProjectListChat(projectId, recordId);
}

/**
 * Inline "Move to project" row under a standalone chat row: pick a project, and
 * the chat continues there with its conversation handed over.
 */
export default function MoveChatPicker({ recordId, currentProjectId, onClose, onMoved }: {
  recordId: string;
  /** The project the chat is in now, left out of the list; null for a standalone chat. */
  currentProjectId: string | null;
  onClose: () => void;
  /** Runs once the chat has moved, before it opens in its new project. */
  onMoved?: () => void;
}) {
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void loadTargets().then((all) => {
      if (cancelled) return;
      const others = all.filter((target) => target.id !== currentProjectId);
      setTargets(others);
      setChoice(others[0]?.id ?? '');
    });
    return () => { cancelled = true; };
  }, [currentProjectId]);

  async function move() {
    const target = targets?.find((entry) => entry.id === choice);
    if (!target) return;
    setBusy(true);
    const error = await moveChatToProject(recordId, target);
    setBusy(false);
    if (error) {
      showToast(error, 'error');
      return;
    }
    onClose();
    onMoved?.();
    showToast(`Moved the chat to ${target.name}. The agent there gets the conversation so far.`, 'success');
    await openMovedChat(target, recordId);
  }

  return (
    <div className="standalone-chat-delete-confirm project-list-chat-move">
      {targets === null ? (
        <span>Loading projects…</span>
      ) : targets.length === 0 ? (
        <span>No other project to move to.</span>
      ) : (
        <select aria-label="Move to project" value={choice} onChange={(event) => setChoice(event.target.value)}>
          {targets.map((target) => (
            <option key={target.id} value={target.id} title={target.root_path}>{target.name}</option>
          ))}
        </select>
      )}
      <button type="button" onClick={onClose}>Cancel</button>
      <button type="button" disabled={busy || !choice} onClick={() => void move()}>Move</button>
    </div>
  );
}
