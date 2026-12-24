import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, writable } from '$lib/stores/storeCompat';

const h = vi.hoisted(() => ({
  sessions: null as unknown as ReturnType<typeof writable<Record<string, any>>>,
  autoContinue: null as unknown as ReturnType<typeof writable<boolean>>,
  items: {} as Record<string, any[]>,
  send: vi.fn(async (_id: string, _text: string) => {}),
}));

vi.mock('$lib/stores/chatViewSettings', async () => {
  const { writable: w } = await import('$lib/stores/storeCompat');
  h.autoContinue = w(true);
  return { chatUsageAutoContinue: h.autoContinue };
});

vi.mock('./registry', () => ({ structuredChatProvider: () => null }));

vi.mock('./session-store', async () => {
  const { writable: w } = await import('$lib/stores/storeCompat');
  h.sessions = w<Record<string, any>>({});
  return {
    structuredSessions: h.sessions,
    findPaneForRecord: () => null,
    recordForPane: () => null,
    recordItemsSnapshot: (id: string) => h.items[id] ?? [],
    subscribeStructuredEvents: () => () => {},
    whenJournalsLoaded: (task: () => void) => task(),
    updateStandaloneStructuredRecord: (id: string, patch: Record<string, unknown>) => {
      h.sessions.update((all) => ({ ...all, [id]: { ...all[id], ...patch } }));
    },
  };
});

vi.mock('./standalone-structured', () => ({ sendStandaloneStructuredMessage: h.send }));

import {
  CONTINUE_PROMPT,
  evaluateUsageContinue,
  ownsUsageContinue,
  startUsageContinue,
  usageContinueAt,
} from './usage-continue';

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const RESET = NOW + 30 * 60_000;

function chat(id: string, extra: Record<string, unknown> = {}) {
  h.sessions.update((all) => ({
    ...all,
    [id]: { id, provider: 'claude', listChat: true, standalone: false, archived: false, lifecycle: 'ready', continuedLimitId: null, ...extra },
  }));
  h.items[id] = [
    { id: 'u1', kind: 'user', text: 'Build it' },
    { id: 'limit-1', kind: 'notice', text: `Claude AI usage limit reached|${Math.floor(RESET / 1000)}` },
  ];
}

describe('usage-continue service', () => {
  let stop: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    h.sessions.set({});
    h.items = {};
    h.autoContinue.set(true);
    h.send.mockClear();
    stop = startUsageContinue();
  });

  afterEach(() => {
    stop?.();
    vi.useRealTimers();
  });

  it('owns list and standalone chats, not grid or side chats', () => {
    expect(ownsUsageContinue({ listChat: true })).toBe(true);
    expect(ownsUsageContinue({ standalone: true })).toBe(true);
    expect(ownsUsageContinue({ standalone: true, side: true })).toBe(false);
    expect(ownsUsageContinue({})).toBe(false);
  });

  it('continues once, a minute after the reset, and remembers it on the record', async () => {
    chat('c1');
    evaluateUsageContinue('c1');
    expect(get(usageContinueAt).c1).toBe(RESET + 60_000);

    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(h.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.send).toHaveBeenCalledWith('c1', CONTINUE_PROMPT);
    expect(get(h.sessions).c1.continuedLimitId).toBe('limit-1');
    expect(get(usageContinueAt).c1).toBeUndefined();

    // A restart (or a second look) never sends it again.
    evaluateUsageContinue('c1');
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('cancels the wait when the chat switches agent', async () => {
    chat('c2');
    evaluateUsageContinue('c2');
    h.sessions.update((all) => ({ ...all, c2: { ...all.c2, provider: 'codex' } }));
    // The record change re-evaluates; the switch notice is now the last item, so no limit trails.
    h.items.c2 = [...h.items.c2, { id: 'u2', kind: 'user', text: 'Carry on' }];
    h.sessions.update((all) => ({ ...all }));
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('does not fire for the old agent even if the limit still trails after a switch', async () => {
    chat('c3');
    evaluateUsageContinue('c3');
    h.sessions.update((all) => ({ ...all, c3: { ...all.c3, provider: 'codex' } }));
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(h.send).not.toHaveBeenCalled();
    expect(get(h.sessions).c3.continuedLimitId).toBe('limit-1');
  });

  it('cancels every wait when the setting is turned off', async () => {
    chat('c4');
    evaluateUsageContinue('c4');
    h.autoContinue.set(false);
    expect(get(usageContinueAt).c4).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('leaves grid chats to their view', () => {
    chat('c5', { listChat: false, standalone: false });
    evaluateUsageContinue('c5');
    expect(get(usageContinueAt).c5).toBeUndefined();
  });
});
