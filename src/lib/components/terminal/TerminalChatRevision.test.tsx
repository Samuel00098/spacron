// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';

const chat = vi.hoisted(() => {
  const memory = () => {
    const store = new Map<string, string>();
    return {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    };
  };
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(globalThis, name, { configurable: true, value: memory() });
  }
  const listeners = new Set<() => void>();
  const self = {
    state: null as Record<string, unknown> | null,
    listeners,
    set(patch: Record<string, unknown>) {
      self.state = { ...self.state, ...patch };
      for (const listener of listeners) listener();
    },
    send: vi.fn(),
    rewind: vi.fn(),
  };
  return self;
});

vi.mock('$lib/services/structured-chat/registry', async (original) => ({
  ...await original<object>(),
  getStructuredChat: () => chat.state,
  subscribeStructuredChat: (_agent: string, listener: () => void) => {
    chat.listeners.add(listener);
    return () => { chat.listeners.delete(listener); };
  },
  sendStructuredChat: chat.send,
}));
vi.mock('$lib/services/structured-chat/session-store', async (original) => ({
  ...await original<object>(),
  rewindStructuredSession: chat.rewind,
}));

import TerminalChatView from './TerminalChatView';

const IMAGE = 'data:image/png;base64,AAAA';
const ITEMS = [
  { id: 'u1', kind: 'user', text: 'opening question' },
  { id: 'a1', kind: 'assistant', text: 'opening answer' },
  { id: 'u2', kind: 'user', text: 'fix this screen', images: [IMAGE] },
  { id: 'a2', kind: 'assistant', text: 'the old reply' },
];

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } } as unknown as typeof IntersectionObserver;
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo ??= () => {};
  globalThis.CSS ??= { escape: (value: string) => value } as unknown as typeof CSS;
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  chat.send.mockReset();
  chat.rewind.mockReset();
  chat.state = {
    status: 'ready', error: null, items: ITEMS, models: [], model: null, effort: null, access: 'ask',
    threadId: 't', approvals: [], subagents: [], contextUsed: null, contextWindow: null,
  };
});
afterEach(cleanup);

async function revise(text: string) {
  const { container } = render(<TerminalChatView sessionId={7} agentPreset="codex" structuredAgent="codex" isRunning standalone />);
  await waitFor(() => expect(container.textContent).toContain('the old reply'));
  const edits = container.querySelectorAll<HTMLElement>('button[aria-label="Edit request"]');
  fireEvent.click(edits[edits.length - 1]);
  fireEvent.change(container.querySelector('textarea[aria-label="Edit request"]')!, { target: { value: text } });
  await act(async () => { fireEvent.click(container.querySelector('.tcr-send-revision')!); });
  return container;
}
const count = (root: HTMLElement, text: string) => root.textContent!.split(text).length - 1;

it('replaces the edited message and its reply, and sends its image again', async () => {
  chat.rewind.mockImplementation(async () => { chat.set({ items: ITEMS.slice(0, 2) }); return true; });
  chat.send.mockImplementation(async (_agent: string, _id: number, text: string, images: string[]) => {
    chat.set({ status: 'working', items: [...ITEMS.slice(0, 2), { id: 'u3', kind: 'user', text, images }] });
  });
  const container = await revise('fix this screen on mobile');

  await waitFor(() => expect(chat.send).toHaveBeenCalledTimes(1));
  expect(chat.rewind).toHaveBeenCalledWith(7, { turnId: 'u2' });
  expect(chat.send).toHaveBeenCalledWith('codex', 7, 'fix this screen on mobile', [IMAGE]);
  await waitFor(() => expect(count(container, 'fix this screen')).toBe(1));
  expect(container.textContent).toContain('fix this screen on mobile');
  expect(container.textContent).toContain('opening answer');
  expect(container.textContent).not.toContain('the old reply');
  expect(container.querySelectorAll(`img[src="${IMAGE}"]`)).toHaveLength(1);
});

it('sends the image again when a message is edited a second time', async () => {
  let sent = 2;
  chat.rewind.mockImplementation(async () => { chat.set({ items: ITEMS.slice(0, 2) }); return true; });
  chat.send.mockImplementation(async (_agent: string, _id: number, text: string, images: string[]) => {
    sent += 1;
    chat.set({ status: 'ready', items: [
      ...ITEMS.slice(0, 2), { id: `u${sent}`, kind: 'user', text, images }, { id: `a${sent}`, kind: 'assistant', text: 'the old reply' },
    ] });
  });
  await revise('first edit');
  await waitFor(() => expect(chat.send).toHaveBeenCalledTimes(1));
  cleanup();
  const container = await revise('second edit');

  await waitFor(() => expect(chat.send).toHaveBeenCalledTimes(2));
  expect(chat.rewind).toHaveBeenLastCalledWith(7, { turnId: 'u3' });
  expect(chat.send).toHaveBeenLastCalledWith('codex', 7, 'second edit', [IMAGE]);
  await waitFor(() => expect(container.querySelectorAll(`img[src="${IMAGE}"]`)).toHaveLength(1));
  expect(container.textContent).not.toContain('first edit');
});

it('sends nothing and keeps the chat when it cannot go back', async () => {
  chat.rewind.mockResolvedValue(false);
  const container = await revise('fix this screen on mobile');

  await waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain('Nothing was sent'));
  expect(chat.send).not.toHaveBeenCalled();
  expect(container.textContent).toContain('the old reply');
});
