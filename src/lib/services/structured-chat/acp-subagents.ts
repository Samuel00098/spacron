/**
 * Subagents an ACP agent runs itself, read from its tool calls.
 *
 * ACP has no message for subagents, so a child is known only by the call that
 * started it. Two things identify that call: the tool name the agent is known to
 * use (`SUBAGENT_TOOLS`), or an input holding a prompt and a subagent type.
 *
 * Seen live: OpenCode, Antigravity, Copilot. From the agent's own source or docs,
 * not run here: Grok, Kimi, Hermes, OMP, Cursor.
 */
import type { StructuredSubagentSession } from './provider';
import { endOpenChildren, isActiveChild, withLog } from './codex-subagents';

type Json = Record<string, unknown>;
type Children = StructuredSubagentSession[];
const str = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value : null;
const rec = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;

const SUBAGENT_TOOLS: Record<string, readonly string[]> = {
  opencode: ['subagent'],
  antigravity: ['invoke_subagent'],
  grok: ['spawn_subagent'],
  kimi: ['Agent'],
  hermes: ['delegate_task'],
  omp: ['task'],
};

interface ChildRef {
  /** The call returned while the child kept working, so its end is not the child's. */
  background: boolean;
  /** Copilot's id for the child, carried by the child's own updates. */
  agentId?: string;
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(contentText).filter(Boolean).join('\n');
  const row = rec(value);
  return row ? contentText(row.text ?? row.content) : '';
}

/** Kimi sends a call's arguments as JSON text, streamed, instead of `rawInput`. */
function inputFrom(update: Json): Json {
  const raw = rec(update.rawInput);
  if (raw) return raw;
  // A finished call's text is its result, never its arguments.
  if (/complete|done|fail|error|cancel/i.test(String(update.status ?? ''))) return {};
  const text = contentText(update.content).trim();
  if (!text.startsWith('{')) return {};
  try { return rec(JSON.parse(text)) ?? {}; } catch { return {}; }
}

function subagentType(input: Json): string | null {
  return str(input.subagent_type) ?? str(input.subagentType) ?? str(input.agent_type);
}

function startsSubagent(agent: string, update: Json, input: Json): boolean {
  const tools = SUBAGENT_TOOLS[agent] ?? [];
  // Some agents put only a title on the call: `Agent: Check quotas`.
  const name = str(update.name) ?? str(update.title)?.split(':')[0].trim();
  return (!!name && tools.includes(name)) || (!!str(input.prompt) && !!subagentType(input));
}

function runsInBackground(agent: string, input: Json, rawOutput: Json | null): boolean {
  // Antigravity's call always returns at launch; Grok's does unless told otherwise.
  if (agent === 'antigravity') return true;
  if (agent === 'grok') return input.run_in_background !== false;
  return input.run_in_background === true
    || input.mode === 'background'
    || rec(rawOutput?.metadata)?.status === 'running'
    || rec(rec(rawOutput?.details)?.async)?.state === 'running';
}

function assignmentFrom(update: Json, input: Json): string | null {
  const batch = Array.isArray(input.tasks) ? input.tasks.map((task) => str(rec(task)?.task) ?? str(task)).filter(Boolean).join('\n') : null;
  // Hermes sends no input, only this text.
  const delegated = contentText(update.content).match(/^Delegating (?:task:|\d+ tasks)\s*([\s\S]+)/)?.[1];
  return str(input.description) ?? str(input.prompt) ?? str(input.Prompt) ?? str(input.task) ?? str(input.goal)
    ?? (batch || null) ?? str(delegated);
}

function childAgentId(update: Json): string | null {
  return str(rec(rec(update._meta)?.['github.com/copilot'])?.agentId);
}

export interface AcpSubagentTracker {
  /** The children after one update, and whether the update was a child's own. */
  observe(sessionId: number, update: Json, children: Children, canStart: boolean, now?: number): { children: Children; consumed: boolean };
  /** The children once the parent's turn is over. */
  endTurn(sessionId: number, children: Children, interrupted: boolean, now?: number): Children;
  forget(sessionId: number): void;
}

export function createAcpSubagentTracker(agent: string, label: string): AcpSubagentTracker {
  const sessions = new Map<number, Map<string, ChildRef>>();
  const refsFor = (sessionId: number) => {
    const refs = sessions.get(sessionId) ?? new Map<string, ChildRef>();
    sessions.set(sessionId, refs);
    return refs;
  };
  const replace = (children: Children, child: StructuredSubagentSession) =>
    children.map((entry) => entry.id === child.id ? child : entry);

  /** An update Copilot marked as coming from one of its subagents. */
  function fromChild(refs: Map<string, ChildRef>, agentId: string, update: Json, children: Children, now: number): Children {
    let child = children.find((entry) => refs.get(entry.id)?.agentId === agentId);
    if (!child) {
      // A call that is still open has not said its child's id. With one such call
      // the match is certain; with more, the text waits for the call's own result.
      const open = children.filter((entry) => isActiveChild(entry) && refs.has(entry.id) && !refs.get(entry.id)!.agentId);
      if (open.length !== 1) return children;
      child = open[0];
      refs.get(child.id)!.agentId = agentId;
    }
    if (update.sessionUpdate === 'agent_message_chunk') {
      return replace(children, { ...child, output: (child.output ?? '') + contentText(update.content) });
    }
    if (update.sessionUpdate === 'tool_call') {
      return replace(children, withLog(child, { at: now, kind: 'tool', text: str(rec(update.rawInput)?.description) ?? str(update.title) ?? 'Used a tool' }));
    }
    return children;
  }

  /** Copilot reports a background child's end through its `read_agent` tool. */
  function readResult(refs: Map<string, ChildRef>, update: Json, children: Children, now: number): Children {
    const text = contentText(update.content);
    const agentId = text.match(/\bagent_id: ([\w-]+)/)?.[1];
    const status = text.match(/\bstatus: (\w+)/)?.[1];
    const child = agentId ? children.find((entry) => refs.get(entry.id)?.agentId === agentId) : undefined;
    if (!child || !status || !/^(idle|completed|failed|cancelled)$/.test(status)) return children;
    return replace(children, {
      ...child,
      status: status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : 'completed',
      output: text.split(/\[Turn \d+\]\n/).pop()!.trim() || child.output,
      completedAt: now,
      exit: undefined,
    });
  }

  return {
    observe(sessionId, update, children, canStart, now = Date.now()) {
      const refs = refsFor(sessionId);
      const agentId = agent === 'copilot' ? childAgentId(update) : null;
      if (agentId && children.length) return { children: fromChild(refs, agentId, update, children, now), consumed: true };

      const id = str(update.toolCallId);
      if (!id || !String(update.sessionUpdate ?? '').startsWith('tool_call')) return { children, consumed: false };
      const previous = children.find((child) => child.id === id);
      const input = inputFrom(update);
      if (!previous && !(canStart && startsSubagent(agent, update, input))) {
        return { children: agent === 'copilot' ? readResult(refs, update, children, now) : children, consumed: false };
      }

      const rawOutput = rec(update.rawOutput);
      const ref = refs.get(id) ?? { background: false };
      ref.background ||= runsInBackground(agent, input, rawOutput);
      refs.set(id, ref);

      const text = contentText(update.content);
      const state = String(update.status ?? '').toLowerCase();
      const ended = /cancel/.test(state) ? 'cancelled' as const
        : /fail|error/.test(state) ? 'failed' as const
          : /complete|done/.test(state) && !ref.background ? 'completed' as const : null;
      // The launch reply names the child, so its later updates can be matched.
      if (agent === 'copilot' && ref.background && !ended) ref.agentId ??= text.match(/\bagent_id: ([\w-]+)/)?.[1];
      const child: StructuredSubagentSession = {
        id,
        parentSessionId: sessionId,
        agent,
        ...previous,
        name: str(input.name) ?? str(input.Role) ?? str(input.agent) ?? subagentType(input) ?? str(input.TypeName) ?? previous?.name,
        model: str(input.model) ?? previous?.model,
        assignment: assignmentFrom(update, input) ?? previous?.assignment ?? '',
        status: ended ?? previous?.status ?? 'running',
        startedAt: previous?.startedAt ?? now,
        ...(ended ? { output: (text || str(rawOutput?.message)) ?? previous?.output, completedAt: now, exit: undefined } : {}),
      };
      return { children: previous ? replace(children, child) : [...children, child], consumed: false };
    },

    endTurn(sessionId, children, interrupted, now = Date.now()) {
      const refs = refsFor(sessionId);
      const settled = children.map((child) => interrupted && isActiveChild(child) && !refs.get(child.id)?.background
        ? { ...child, status: 'cancelled' as const, completedAt: now }
        : child);
      // Nothing after the turn says how a background child ended, so neither do we.
      return endOpenChildren(settled, `${label} did not report how this subagent ended.`, now);
    },

    forget(sessionId) {
      sessions.delete(sessionId);
    },
  };
}
