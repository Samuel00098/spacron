import { newStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import { openNewProjectThread } from '$lib/stores/defaultChat';
import { showToast } from '$lib/stores/notification';

/**
 * The start of a thread's header: "project /", ahead of the title. Like T3 Code,
 * clicking the project's name starts a new thread in it, and clicking
 * "No Project" (`standalone`) starts one without a project. The name of a
 * project that was removed is plain text.
 */
export default function ThreadPlace({ name, projectId, standalone = false }: {
  name: string;
  projectId: string | null;
  standalone?: boolean;
}) {
  async function startThread() {
    try {
      if (standalone) newStandaloneStructuredChat();
      else if (projectId) await openNewProjectThread(projectId);
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  return (
    <>
      {standalone || projectId ? (
        <button
          type="button"
          className="project-list-chat-folder thread-place-btn"
          aria-label={`New thread in ${name}`}
          title={`New thread in ${name}`}
          onClick={() => void startThread()}
        >
          {name}
        </button>
      ) : (
        <span className="project-list-chat-folder">{name}</span>
      )}
      <span className="project-list-chat-sep" aria-hidden="true">/</span>
    </>
  );
}
