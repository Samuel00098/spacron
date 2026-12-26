/**
 * Commands an ACP agent leaves running after its reply.
 *
 * ACP has no message for these, so each agent is read its own way. How it says
 * a command started, and how its end is known:
 * - Grok: its own `_x.ai/session/update` messages say both.
 * - OpenCode: the call's result names the process; it ended once that is gone.
 * - Copilot: the call's result names a shell; its session log records the end.
 * - Antigravity: its session log records both.
 * - Cursor: a file per command holds its state, but not which chat ran it.
 *
 * Shapes taken from real sessions, except Cursor's: read from its program (2026.12.23). Agents not listed have no known
 * signal, so they show no tasks rather than ones that never end.
 */
import type { StructuredBackgroundTask } from './codex-session';

type Json = Record<string, unknown>;
type Tasks = StructuredBackgroundTask[];
const str = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value : null;
const rec = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;

/** Mirrors `BackgroundReport` in `agent_background.rs`. */
export interface BackgroundReport {
  running: { id: string; command: string; title?: string | null; outputFile: string | null; startedAt: string }[];
  finishedShells: { shellId: string; at: string }[];
  endedPids: number[];
}

interface Host {
  tasks(sessionId: number): Tasks;
  setTasks(sessionId: number, tasks: Tasks): void;
  working(sessionId: number): boolean;
  check(agent: string, nativeId: string, pids: number[]): Promise<BackgroundReport>;
}

interface Session {
  nativeId: string;
  startedAt: number;
  /** A call's input comes before the result that says it went to the background. */
  inputs: Map<string, Json>;
  /** Cursor: every command this chat ran, to tell its own from another chat's. */
  commands: Set<string>;
  /** What to ask about each listed task: its process or its shell. */
  refs: Map<string, { pid?: number; shellId?: string; startedAt: number }>;
  timer: ReturnType<typeof setTimeout> | null;
}

export const BACKGROUND_POLL_MS = 3000;
/** Their calls never say a command went to the background, so they are asked during every turn. */
const LISTED = new Set(['antigravity', 'cursor']);
const POLLED = new Set(['antigravity', 'copilot', 'cursor', 'hermes', 'kimi', 'opencode']);

function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(contentText).filter(Boolean).join('\n');
  const row = rec(value);
  return row ? contentText(row.text ?? row.content) : '';
}

function grokTask(row: Json): StructuredBackgroundTask | null {
  const id = str(row.task_id);
  const command = str(row.command);
  return id ? { id, description: str(row.description) ?? command ?? 'Background command', command, outputFile: str(row.output_file) } : null;
}

export function createAcpBackgroundTracker(agent: string, host: Host) {
  const sessions = new Map<number, Session>();

  function add(sessionId: number, task: StructuredBackgroundTask): void {
    host.setTasks(sessionId, [...host.tasks(sessionId).filter((entry) => entry.id !== task.id), task]);
  }

  function remove(sessionId: number, ids: (string | null)[]): void {
    const tasks = host.tasks(sessionId);
    const left = tasks.filter((task) => !ids.includes(task.id));
    for (const id of ids) if (id) sessions.get(sessionId)?.refs.delete(id);
    if (left.length !== tasks.length) host.setTasks(sessionId, left);
  }

  function schedule(sessionId: number): void {
    const session = sessions.get(sessionId);
    if (!session || session.timer || !POLLED.has(agent)) return;
    session.timer = setTimeout(() => void poll(sessionId, session), BACKGROUND_POLL_MS);
  }

  async function poll(sessionId: number, session: Session): Promise<void> {
    const pids = [...session.refs.values()].flatMap((ref) => ref.pid ?? []);
    const report = await host.check(agent, session.nativeId, pids).catch(() => null);
    if (sessions.get(sessionId) !== session) return;
    session.timer = null;
    if (report) apply(sessionId, session, report);
    if (host.tasks(sessionId).length || (LISTED.has(agent) && host.working(sessionId))) schedule(sessionId);
  }

  function apply(sessionId: number, session: Session, report: BackgroundReport): void {
    if (LISTED.has(agent)) {
      // A command from before this process started died with the previous one.
      const tasks = report.running
        .filter((task) => Date.parse(task.startedAt) >= session.startedAt)
        .filter((task) => agent !== 'cursor' || session.commands.has(task.command.trim()))
        .map((task) => ({ id: task.id, description: task.title || task.command || 'Background command', command: task.command || null, outputFile: task.outputFile }));
      const key = (list: Tasks) => list.map((task) => task.id).join('\n');
      if (key(tasks) !== key(host.tasks(sessionId))) host.setTasks(sessionId, tasks);
      return;
    }
    const ended = [...session.refs].filter(([, ref]) =>
      (ref.pid !== undefined && report.endedPids.includes(ref.pid))
      // Shell numbers start again with each process, so an older end is another shell's.
      || report.finishedShells.some((shell) => shell.shellId === ref.shellId && Date.parse(shell.at) >= ref.startedAt));
    remove(sessionId, ended.map(([id]) => id));
  }

  function observeGrok(sessionId: number, update: Json): void {
    if (update.sessionUpdate === 'task_backgrounded') {
      const task = grokTask(update);
      if (task) add(sessionId, task);
    } else if (update.sessionUpdate === 'background_tasks' && Array.isArray(update.tasks)) {
      const running = update.tasks.map(rec).filter((row): row is Json => row?.status === 'running');
      host.setTasks(sessionId, running.map(grokTask).filter((task): task is StructuredBackgroundTask => !!task));
    } else if (update.sessionUpdate === 'task_completed') {
      remove(sessionId, [str(rec(update.task_snapshot)?.task_id)]);
    }
  }

  function observeCall(sessionId: number, session: Session, update: Json): void {
    const callId = str(update.toolCallId);
    if (!callId) return;
    const input = { ...session.inputs.get(callId), ...rec(update.rawInput) };
    const status = str(update.status);
    const text = contentText(update.content);
    if (agent === 'hermes' || agent === 'omp') {
      input.command ??= /^\$ (.+)/.exec(text)?.[1] ?? /^\$ (.+)/.exec(str(update.title) ?? '')?.[1];
    }
    if (agent === 'kimi' && status !== 'completed' && text.trimStart().startsWith('{')) {
      try {
        input.command ??= str(rec(JSON.parse(text))?.command);
      } catch { /* Arguments may still be streaming. */ }
    }
    if (status !== 'completed' && status !== 'failed') {
      session.inputs.set(callId, input);
      return;
    }
    session.inputs.delete(callId);
    const command = str(input.command);
    const description = str(input.description) ?? command ?? 'Background command';
    if (agent === 'omp') {
      // The call returns successfully while the job runs. A later update settles it.
      const job = rec(rec(rec(update.rawOutput)?.details)?.async);
      const id = str(job?.jobId);
      if (!id || job?.type !== 'bash') return;
      if (status === 'completed' && job.state === 'running') add(sessionId, { id, command, description });
      else remove(sessionId, [id]);
      return;
    }
    if (status === 'failed') return;
    if (agent === 'kimi' || agent === 'hermes') {
      const result = str(update.rawOutput) ?? text;
      let id: string | undefined;
      let pid: number;
      let title: string | undefined;
      if (agent === 'kimi') {
        const start = /^task_id: (\S+)\r?\npid: (\d+)\r?\ndescription: (.*?)\r?\nstatus: running\r?\n(?:detached_by_user: true\r?\n)?automatic_notification: true/s.exec(result);
        id = start?.[1];
        pid = Number(start?.[2]);
        title = start?.[3];
      } else {
        if (!/^- \*\*(?:output:\*\* Background process started|status:\*\* yielded_to_background)$/m.test(result)) return;
        id = /^- \*\*session_id:\*\* (\S+)$/m.exec(result)?.[1];
        pid = Number(/^- \*\*pid:\*\* (\d+)$/m.exec(result)?.[1]);
      }
      if (!id || !Number.isInteger(pid) || pid <= 0 || pid > 0xffffffff) return;
      session.refs.set(id, { pid, startedAt: Date.now() });
      add(sessionId, { id, command, description: title || description });
      schedule(sessionId);
      return;
    }
    if (agent === 'opencode') {
      const shellId = /background \(shell ID: (sh_\w+)\)/.exec(text)?.[1] ?? str(rec(rec(update.rawOutput)?.metadata)?.shellID);
      const pid = Number(/^PID: (\d+)\s*$/m.exec(text)?.[1]);
      const outputFile = /^Output is streaming to: (.+?)\s*$/m.exec(text)?.[1] ?? null;
      // Without the process there would be no way to tell when it ends.
      if (!shellId || !pid || !outputFile) return;
      session.refs.set(shellId, { pid, startedAt: Date.now() });
      add(sessionId, { id: shellId, description, command, outputFile });
      schedule(sessionId);
      return;
    }
    const started = /^<command started in background with shellId: ([^>\s]+)>/m.exec(text)?.[1];
    if (started) {
      session.refs.set(callId, { shellId: started, startedAt: Date.now() });
      // The call's own id, so the box shows that call's output.
      add(sessionId, { id: callId, description, command });
      schedule(sessionId);
      return;
    }
    // Copilot also shows an end when it reads or stops the shell itself.
    const named = str(input.shellId);
    const stopped = named && /^stop_/.test(str(update.name) ?? '') ? named : null;
    const ended = named && text.includes(`<shellId: ${named} completed with exit code`) ? named : stopped;
    if (ended) remove(sessionId, [...session.refs].filter(([, ref]) => ref.shellId === ended).map(([id]) => id));
  }

  return {
    /** Call once the chat is open: anything sent earlier is replayed history. */
    opened(sessionId: number, nativeId: string, startedAt: number): void {
      // The log's times are whole seconds.
      sessions.set(sessionId, { nativeId, startedAt: Math.floor(startedAt / 1000) * 1000, inputs: new Map(), commands: new Set(), refs: new Map(), timer: null });
    },

    observe(sessionId: number, update: Json): void {
      const session = sessions.get(sessionId);
      if (!session) return;
      if (agent === 'grok') observeGrok(sessionId, update);
      else if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return;
      else if (LISTED.has(agent)) {
        const command = str(rec(update.rawInput)?.command);
        if (command) session.commands.add(command.trim());
        schedule(sessionId);
      }
      else if (POLLED.has(agent) || agent === 'omp') observeCall(sessionId, session, update);
    },

    forget(sessionId: number): void {
      const timer = sessions.get(sessionId)?.timer;
      if (timer) clearTimeout(timer);
      sessions.delete(sessionId);
    },
  };
}
