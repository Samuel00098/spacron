import type { StructuredBackgroundTask } from '$lib/services/structured-chat/codex-session';

/** Stays up after a reply ends for as long as the agent says something is still running. */
export function BackgroundTasks({
  tasks,
  onViewInTerminal,
}: {
  tasks?: StructuredBackgroundTask[];
  onViewInTerminal?: (task: StructuredBackgroundTask) => void;
}) {
  if (!tasks?.length) return null;
  return (
    <div className="tcr-background" role="status">
      <div className="tcr-background-head">
        <span className="terminal-chat-dots" aria-hidden="true"><i /><i /><i /></span>
        <span>{tasks.length === 1 ? '1 background task running' : `${tasks.length} background tasks running`}</span>
      </div>
      {tasks.map((task) => (
        <div key={task.id} className="tcr-background-row">
          {onViewInTerminal && (
            <button
              type="button"
              className="tcr-background-view-btn"
              onClick={() => onViewInTerminal(task)}
              title={`View "${task.description}" in terminal`}
              aria-label={`View ${task.description} in terminal`}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <path d="m7.5 9.5 3 2.5-3 2.5M13 15h3.5" />
              </svg>
              <span>View</span>
            </button>
          )}
          <div className="tcr-background-task" title={task.description}>{task.description}</div>
        </div>
      ))}
    </div>
  );
}
