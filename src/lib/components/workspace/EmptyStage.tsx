import { useEffect, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import { showToast } from '$lib/stores/notification';
import { openProject } from '$lib/stores/workspace';
import { showProjectListChat, startStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import { openProjectOnBlankThread, openProjectStartChat, openStartupStandaloneChat, projectOpenRequests, workspaceSettled } from '$lib/stores/defaultChat';
import { createProjectListChat } from '$lib/services/structured-chat/standalone-structured';
import './EmptyStage.css';

/**
 * The stage with nothing on it. The app opens a chat here by itself (the
 * standalone chat with no project, the project's top chat in a project); this is
 * what is left once that chat is closed, or for a project with no chats.
 */
export default function EmptyStage({ project }: { project: { id: string; name: string; root_path: string } | null }) {
  const settled = useStore(workspaceSettled);
  const openRequests = useStore(projectOpenRequests);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    // Wait until startup has reopened the last project, or a moment with no
    // project would open the standalone chat over it.
    if (!settled) return;
    if (project) void openProjectStartChat(project.id, project.root_path);
    else void openStartupStandaloneChat();
  }, [settled, project?.id, openRequests]);

  function newChat() {
    if (project) showProjectListChat(project.id, createProjectListChat(project.id, project.root_path).id);
    else startStandaloneStructuredChat();
  }

  async function openFolder() {
    setOpening(true);
    try {
      await openProjectOnBlankThread(openProject);
    } catch (error) {
      showToast(`Could not open the project. ${String(error)}`, 'error');
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="empty-stage-actions">
      <button type="button" className="empty-stage-primary" onClick={newChat}>
        {project ? `New thread in ${project.name}` : 'New thread'}
      </button>
      {!project && (
        <button type="button" onClick={() => void openFolder()} disabled={opening}>
          {opening ? 'Opening…' : 'Open a project folder'}
        </button>
      )}
    </div>
  );
}
