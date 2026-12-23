import { openBlankProjectThread } from '$lib/stores/defaultChat';
import { showToast } from '$lib/stores/notification';

/**
 * The start of a thread's header: "project /", ahead of the title. Like T3 Code,
 * clicking the project's name starts a new thread in it. Without a project
 * ("No Project", or one that was removed) the name is plain text.
 */
export default function ThreadPlace({ name, projectId }: { name: string; projectId: string | null }) {
  return (
    <>
      {projectId ? (
        <button
          type="button"
          className="project-list-chat-folder thread-place-btn"
          aria-label={`New thread in ${name}`}
          title={`New thread in ${name}`}
          onClick={() => {
            void openBlankProjectThread(projectId).catch((error) => {
              showToast(error instanceof Error ? error.message : String(error), 'error');
            });
          }}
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
