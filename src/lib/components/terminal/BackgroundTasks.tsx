import { useEffect, useRef, useState } from 'react';
import { backendInvoke } from '$lib/services/backend';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import type { StructuredBackgroundTask } from '$lib/services/structured-chat/codex-session';

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const POLL_MS = 1000;

/** Live output of one task: its output file when it has one, else what the agent streamed. */
export function TaskOutput({ task, streamed }: { task: Pick<StructuredBackgroundTask, 'outputFile'>; streamed?: string | null }) {
  const [fileText, setFileText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLPreElement>(null);
  const stickRef = useRef(true);
  const outputFile = task.outputFile?.trim() || null;

  useEffect(() => {
    if (!outputFile) return;
    let stopped = false;
    const read = async () => {
      try {
        const text = await backendInvoke<string>('fs_tail_task_output', { path: outputFile });
        if (stopped) return;
        setFileText(text);
        setError(null);
      } catch (reason) {
        // No file yet, or already cleaned up: nothing the user can act on.
        if (!stopped) setError(/does not exist/i.test(String(reason)) ? null : String(reason));
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [outputFile]);

  const raw = (outputFile ? fileText : streamed) ?? streamed ?? '';
  const text = raw.replace(ANSI_RE, '');

  useEffect(() => {
    const box = boxRef.current;
    if (box && stickRef.current) box.scrollTop = box.scrollHeight;
  }, [text]);

  return (
    <pre
      ref={boxRef}
      className="tcr-background-output"
      aria-live="off"
      onScroll={(event) => {
        const box = event.currentTarget;
        stickRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
      }}
    >
      {text || (error && !streamed ? `Waiting for output… (${error})` : 'Waiting for output…')}
    </pre>
  );
}

/** Output of a command that is still running, read only while this is on screen. */
export function LiveCommandOutput({ liveTask, streamed }: { liveTask?: TerminalChatItem['liveTask']; streamed?: string | null }) {
  const [outputFile, setOutputFile] = useState<string | undefined>();
  const conversationId = liveTask?.conversationId;
  const taskId = liveTask?.taskId;
  useEffect(() => {
    setOutputFile(undefined);
    if (!conversationId || !taskId) return;
    let timer: number | undefined;
    let stopped = false;
    const find = async (triesLeft: number) => {
      const path = await backendInvoke<string | null>('claude_task_output_path', { conversationId, taskId }).catch(() => null);
      if (stopped) return;
      if (path) setOutputFile(path);
      else if (triesLeft > 0) timer = window.setTimeout(() => void find(triesLeft - 1), POLL_MS);
    };
    void find(5);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [conversationId, taskId]);
  if (!outputFile && !streamed) return <div className="tcr-muted">Running…</div>;
  return <TaskOutput task={{ outputFile }} streamed={streamed} />;
}

/** Stays up after a reply ends for as long as the agent says something is still running. */
export function BackgroundTasks({
  tasks,
  onViewInTerminal,
  outputFor,
}: {
  tasks?: StructuredBackgroundTask[];
  onViewInTerminal?: (task: StructuredBackgroundTask) => void;
  /** Output the agent streamed for a task when it has no output file. */
  outputFor?: (task: StructuredBackgroundTask) => string | null | undefined;
}) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  if (!tasks?.length) return null;
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <div className="tcr-background" role="status">
      <div className="tcr-background-head">
        <span className="terminal-chat-dots" aria-hidden="true"><i /><i /><i /></span>
        <span>{tasks.length === 1 ? '1 background task running' : `${tasks.length} background tasks running`}</span>
      </div>
      {tasks.map((task) => {
        const isOpen = open.has(task.id);
        return (
          <div key={task.id} className="tcr-background-item">
            <div className="tcr-background-row">
              <button
                type="button"
                className="tcr-background-view-btn"
                onClick={() => toggle(task.id)}
                aria-expanded={isOpen}
                title={`${isOpen ? 'Hide' : 'View'} live output of "${task.description}"`}
                aria-label={`${isOpen ? 'Hide' : 'View'} live output of ${task.description}`}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="2.5" />
                  <path d="m7.5 9.5 3 2.5-3 2.5M13 15h3.5" />
                </svg>
                <span>{isOpen ? 'Hide' : 'View'}</span>
              </button>
              {isOpen && onViewInTerminal && (
                <button
                  type="button"
                  className="tcr-background-view-btn"
                  onClick={() => onViewInTerminal(task)}
                  title={`Open "${task.description}" in a terminal tab`}
                  aria-label={`Open ${task.description} in a terminal tab`}
                >
                  <span>Terminal</span>
                </button>
              )}
              <div className="tcr-background-task" title={task.description}>{task.description}</div>
            </div>
            {isOpen && <TaskOutput task={task} streamed={outputFor?.(task)} />}
          </div>
        );
      })}
    </div>
  );
}
