/**
 * Codex's own subagents, read from the events of its app-server connection.
 *
 * A subagent is a thread of its own. The thread that started it reports a
 * `subAgentActivity` item (or, in Codex's other multi-agent mode, a
 * `collabAgentToolCall`), and the child's own events then arrive on the same
 * connection carrying the child's `threadId`. Those belong to the child: applied
 * to the chat they would put its messages, token count and turn end on the parent.
 *
 * Event shapes from live runs of codex-cli 0.180.0.
 */
import type { StructuredSubagentLogEntry, StructuredSubagentSession } from './provider';

type Json = Record<string, unknown>;
type Children = StructuredSubagentSession[];
const str = (value: unknown): string | null => typeof value === 'string' && value ? value : null;
const rec = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;

export const LOG_LIMIT = 20;

export const isActiveChild = (child: StructuredSubagentSession): boolean =>
  child.status === 'starting' || child.status === 'running' || child.status === 'needs-input';

export function withLog(child: StructuredSubagentSession, entry: StructuredSubagentLogEntry): StructuredSubagentSession {
  return { ...child, log: [...(child.log ?? []), entry].slice(-LOG_LIMIT) };
}

/** Children still open when their agent can no longer report on them. */
export function endOpenChildren(children: Children, detail: string, now = Date.now()): Children {
  if (!children.some(isActiveChild)) return children;
  return children.map((child) => isActiveChild(child)
    ? { ...child, status: 'exited', completedAt: now, exit: { clean: false, code: null, detail } }
    : child);
}

function finish(child: StructuredSubagentSession, status: StructuredSubagentSession['status'], now: number): StructuredSubagentSession {
  return { ...child, status, completedAt: child.completedAt ?? now };
}

/** What a child is doing, for its activity list. */
function activityText(item: Json): string | null {
  switch (item.type) {
    case 'commandExecution': return str(item.command);
    case 'fileChange': return 'Edited files';
    case 'mcpToolCall': return [str(item.server), str(item.tool)].filter(Boolean).join(': ') || null;
    case 'webSearch': return `Searched the web${str(item.query) ? `: ${str(item.query)}` : ''}`;
    default: return null;
  }
}

const COLLAB_ENDS: Record<string, StructuredSubagentSession['status']> = {
  completed: 'completed', errored: 'failed', interrupted: 'cancelled', shutdown: 'cancelled', notFound: 'lost',
};

/**
 * The chat's children after one Codex event. `consumed` means the event was a
 * child's own and must not reach the parent chat. Only threads already reported
 * as children are treated so; any other thread id is left to the chat.
 */
export function applyCodexSubagentEvent(
  parentSessionId: number,
  parentThreadId: string | null,
  children: Children,
  method: string | null,
  params: Json,
  now = Date.now(),
): { children: Children; consumed: boolean } {
  let next = children;
  const find = (id: string | null) => next.find((child) => child.id === id);
  const put = (child: StructuredSubagentSession) => {
    next = next.some((entry) => entry.id === child.id)
      ? next.map((entry) => entry.id === child.id ? child : entry)
      : [...next, child];
  };
  const create = (id: string, extra: Partial<StructuredSubagentSession>): StructuredSubagentSession =>
    ({ id, parentSessionId, agent: 'codex', assignment: '', status: 'running', startedAt: now, ...extra });

  const item = method === 'item/started' || method === 'item/completed' ? rec(params.item) : null;
  if (item?.type === 'subAgentActivity') {
    const id = str(item.agentThreadId);
    if (id && id !== parentThreadId) {
      const known = find(id);
      const child = known ?? create(id, {
        name: str(item.agentPath)?.split('/').filter(Boolean).pop(),
        model: str(item.model) ?? undefined,
      });
      if (item.kind === 'completed' && isActiveChild(child)) put(finish(child, 'completed', now));
      else if (item.kind === 'interrupted' && isActiveChild(child)) put(finish(child, 'cancelled', now));
      else if (!known) put(child);
    }
  } else if (item?.type === 'collabAgentToolCall') {
    if (item.tool === 'spawnAgent') {
      for (const value of Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []) {
        const id = str(value);
        if (!id || id === parentThreadId) continue;
        const known = find(id);
        put({
          ...(known ?? create(id, {})),
          assignment: str(item.prompt) ?? known?.assignment ?? '',
          model: str(item.model) ?? known?.model,
        });
      }
    }
    for (const [id, value] of Object.entries(rec(item.agentsStates) ?? {})) {
      const child = find(id);
      const state = rec(value);
      const end = COLLAB_ENDS[str(state?.status) ?? ''];
      if (child && end && isActiveChild(child)) {
        put(finish({ ...child, output: str(state?.message) ?? child.output }, end, now));
      }
    }
  }

  const threadId = str(params.threadId);
  const child = threadId && threadId !== parentThreadId ? find(threadId) : undefined;
  if (!child) return { children: next, consumed: false };

  if (method === 'turn/started') {
    put({ ...child, status: 'running', completedAt: undefined, exit: undefined });
  } else if (method === 'turn/completed') {
    const turn = rec(params.turn);
    const status = str(turn?.status);
    const error = str(rec(turn?.error)?.message);
    put(finish(
      status === 'failed' && error ? { ...child, output: error } : child,
      status === 'failed' ? 'failed' : status === 'interrupted' ? 'cancelled' : 'completed',
      now,
    ));
  } else if (method === 'error' && params.willRetry !== true) {
    put(finish({ ...child, output: str(rec(params.error)?.message) ?? child.output }, 'failed', now));
  } else if (method === 'item/completed' && item?.type === 'agentMessage' && item.phase !== 'commentary' && str(item.text)) {
    put({ ...child, output: str(item.text)! });
  } else if (method === 'item/started' && item) {
    const text = activityText(item);
    if (text) put(withLog(child, { at: now, kind: 'tool', text }));
  }
  return { children: next, consumed: true };
}
