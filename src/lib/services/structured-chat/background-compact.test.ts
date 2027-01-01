import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  let listener: (() => void) | null = null;
  let state: {
    status: 'ready' | 'working' | 'starting' | 'failed' | 'closed';
    contextUsed: number | null;
    contextWindow: number | null;
    availableCommands?: { name: string }[];
  } = { status: 'ready', contextUsed: 160_000, contextWindow: 200_000 };

  return {
    compactSession: vi.fn(),
    compactChat: vi.fn(async () => {
      state = { ...state, contextUsed: 40_000 };
    }),
    toast: vi.fn(),
    getState: () => state,
    setState: (next: typeof state) => {
      state = next;
      listener?.();
    },
    subscribe: vi.fn((_agent: string, fn: () => void) => {
      listener = fn;
      return () => {
        if (listener === fn) listener = null;
      };
    }),
    provider: {
      agent: 'claude',
      label: 'Claude Code',
      capabilities: { compact: 'native' as const },
    },
  };
});

vi.mock('./session-store', () => ({
  compactStructuredSession: mocks.compactSession,
}));

vi.mock('./registry', () => ({
  compactStructuredChat: mocks.compactChat,
  getStructuredChat: () => mocks.getState(),
  structuredChatProvider: () => mocks.provider,
  subscribeStructuredChat: mocks.subscribe,
}));

vi.mock('$lib/stores/notification', () => ({
  showToast: mocks.toast,
}));

import { backgroundAutoCompact } from '$lib/stores/settings';
import {
  __resetBackgroundCompactForTests,
  cancelQueuedBackgroundCompact,
  formatCompactSavings,
  getBackgroundCompact,
  maybeAutoBackgroundCompact,
  startBackgroundCompact,
} from './background-compact';

beforeEach(() => {
  __resetBackgroundCompactForTests();
  mocks.compactSession.mockClear();
  mocks.compactChat.mockClear();
  mocks.toast.mockClear();
  backgroundAutoCompact.set(false);
  mocks.setState({ status: 'ready', contextUsed: 160_000, contextWindow: 200_000 });
});

afterEach(() => {
  backgroundAutoCompact.set(false);
  __resetBackgroundCompactForTests();
});

describe('background-compact', () => {
  it('formats token savings cleanly', () => {
    expect(formatCompactSavings(160_000, 40_000)).toBe('160k → 40k (-75%)');
    expect(formatCompactSavings(null, 40_000)).toBeNull();
  });

  it('compacts immediately when idle and records before/after tokens', async () => {
    const result = await startBackgroundCompact('claude', 11);
    expect(result).toBe('done');
    expect(mocks.compactSession).toHaveBeenCalledWith(11);
    expect(mocks.compactChat).toHaveBeenCalledWith('claude', 11, false);
    expect(getBackgroundCompact(11)).toMatchObject({
      status: 'done',
      tokensBefore: 160_000,
      tokensAfter: 40_000,
    });
  });

  it('queues compaction while working and executes automatically when the turn finishes', async () => {
    mocks.setState({ status: 'working', contextUsed: 170_000, contextWindow: 200_000 });
    const result = await startBackgroundCompact('claude', 12);
    expect(result).toBe('queued');
    expect(getBackgroundCompact(12)?.status).toBe('queued');
    expect(mocks.compactChat).not.toHaveBeenCalled();

    mocks.setState({ status: 'ready', contextUsed: 175_000, contextWindow: 200_000 });
    await vi.waitFor(() => {
      expect(getBackgroundCompact(12)?.status).toBe('done');
    });
    expect(mocks.compactChat).toHaveBeenCalledExactlyOnceWith('claude', 12, false);
  });

  it('supports cancelling a queued compaction before the turn ends', async () => {
    mocks.setState({ status: 'working', contextUsed: 170_000, contextWindow: 200_000 });
    await startBackgroundCompact('claude', 13);
    cancelQueuedBackgroundCompact(13);
    expect(getBackgroundCompact(13)).toBeNull();
    mocks.setState({ status: 'ready', contextUsed: 175_000, contextWindow: 200_000 });
    await Promise.resolve();
    expect(mocks.compactChat).not.toHaveBeenCalled();
  });

  it('auto-compacts once per 80% threshold crossing when enabled', async () => {
    backgroundAutoCompact.set(true);
    const high = { status: 'ready' as const, contextUsed: 165_000, contextWindow: 200_000 };
    expect(maybeAutoBackgroundCompact('claude', 14, high as never)).toBe(true);
    await vi.waitFor(() => {
      expect(getBackgroundCompact(14)?.status).toBe('done');
    });
    // Still high -> does not loop.
    expect(mocks.compactChat).toHaveBeenCalledWith('claude', 14, true);
    expect(maybeAutoBackgroundCompact('claude', 14, high as never)).toBe(false);
    // Drops below 70% -> resets high-water mark so a later crossing triggers again.
    expect(maybeAutoBackgroundCompact('claude', 14, { ...high, contextUsed: 80_000 } as never)).toBe(false);
    expect(maybeAutoBackgroundCompact('claude', 14, high as never)).toBe(true);
  });
});
