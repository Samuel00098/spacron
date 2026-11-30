import type { StructuredBackgroundTask } from '$lib/services/structured-chat/codex-session';

/** Stays up after a reply ends for as long as the agent says something is still running. */
export function BackgroundTasks({ tasks }: { tasks?: StructuredBackgroundTask[] }) {
  if (!tasks?.length) return null;
  return (
    <div className="tcr-background" role="status">
      <div className="tcr-background-head">
        <span className="terminal-chat-dots" aria-hidden="true"><i /><i /><i /></span>
        <span>{tasks.length === 1 ? '1 background task running' : `${tasks.length} background tasks running`}</span>
      </div>
      {tasks.map((task) => (
        <div key={task.id} className="tcr-background-task" title={task.description}>{task.description}</div>
      ))}
    </div>
  );
}
