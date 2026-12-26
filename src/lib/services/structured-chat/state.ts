import type { TerminalChatItem } from '$lib/services/terminal-chat';
import type { StructuredAccess, StructuredChatState } from './codex-session';

export const RESUME_TURN_PROMPT = 'Continue from where you stopped without repeating completed work.';

export function initialStructuredState(access: StructuredAccess = 'ask', previous?: StructuredChatState): StructuredChatState {
  return {
    status: 'starting',
    error: null,
    stoppedTurn: null,
    items: previous?.items ?? [],
    models: previous?.models ?? [],
    model: previous?.model ?? null,
    effort: previous?.effort ?? null,
    fast: previous?.fast,
    ultracode: previous?.ultracode,
    mode: previous?.mode ?? null,
    access: previous?.access ?? access,
    threadId: null,
    approvals: [],
    subagents: previous?.subagents ?? [],
    // A new process has none of the old one's tasks.
    backgroundTasks: [],
    pendingQueue: [],
    restoredMode: previous?.restoredMode ?? null,
    contextUsed: null,
    contextWindow: null,
  };
}

/** The state without one approval, once it was answered somewhere else. */
export function withoutApproval(state: StructuredChatState, requestId: string | number): Partial<StructuredChatState> {
  return { approvals: state.approvals.filter((approval) => String(approval.requestId) !== String(requestId)) };
}

export class StructuredStateStore {
  readonly states = new Map<number, StructuredChatState>();
  private readonly listeners = new Set<() => void>();
  private pendingFrame: number | null = null;

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get(sessionId: number): StructuredChatState | null {
    return this.states.get(sessionId) ?? null;
  }

  set(sessionId: number, state: StructuredChatState): void {
    this.states.set(sessionId, state);
    this.flushEmit();
  }

  update(sessionId: number, patch: Partial<StructuredChatState> | ((state: StructuredChatState) => Partial<StructuredChatState>)): void {
    const current = this.states.get(sessionId);
    if (!current) return;
    this.states.set(sessionId, { ...current, ...(typeof patch === 'function' ? patch(current) : patch) });
    this.flushEmit();
  }

  upsert(sessionId: number, item: TerminalChatItem): void {
    this.update(sessionId, (state) => {
      const index = state.items.findIndex((candidate) => candidate.id === item.id);
      if (index < 0) return { items: [...state.items, { ...item, time: item.time ?? new Date().toISOString() }] };
      const items = state.items.slice();
      items[index] = { ...items[index], ...item };
      return { items };
    });
  }

  append(sessionId: number, id: string, kind: TerminalChatItem['kind'], text: string): void {
    const current = this.states.get(sessionId);
    if (!current) return;
    const index = current.items.findIndex((item) => item.id === id);
    const items = index < 0
      ? [...current.items, { id, kind, text, time: new Date().toISOString() }]
      : current.items.map((item, i) => (i === index ? { ...item, text: item.text + text } : item));
    this.states.set(sessionId, { ...current, items });
    this.scheduleEmit();
  }

  delete(sessionId: number): void {
    this.states.delete(sessionId);
    this.flushEmit();
  }

  /** Flush any batched streaming notifications immediately. */
  flush(): void {
    if (this.pendingFrame !== null) this.flushEmit();
  }

  private scheduleEmit(): void {
    if (typeof requestAnimationFrame !== 'function') {
      this.emit();
      return;
    }
    if (this.pendingFrame !== null) return;
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = null;
      this.emit();
    });
  }

  private flushEmit(): void {
    if (this.pendingFrame !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.pendingFrame);
      this.pendingFrame = null;
    }
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
