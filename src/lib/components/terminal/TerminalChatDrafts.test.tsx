// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';

vi.hoisted(() => {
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
});

import TerminalChatView from './TerminalChatView';
import { readChatDraft, writeChatDraft } from '$lib/services/structured-chat/drafts';

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } } as unknown as typeof IntersectionObserver;
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo ??= () => {};
  globalThis.CSS ??= { escape: (value: string) => value } as unknown as typeof CSS;
});
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(cleanup);

const view = (sessionId: number, savedThreadId?: string) => (
  <TerminalChatView sessionId={sessionId} savedThreadId={savedThreadId} agentPreset="codex" structuredAgent="codex"
    isRunning={false} standalone lazyStart />
);
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 400)); });
const box = (root: HTMLElement) => root.querySelector<HTMLTextAreaElement>('textarea')!;
const type = (root: HTMLElement, value: string) => fireEvent.change(box(root), { target: { value } });

it('gives unsent text back to its own chat after a restart, not to the chat with its old number', async () => {
  const before = render(view(-1000, 'ss_a'));
  type(before.container, 'for chat A');
  await settle();
  before.unmount();
  sessionStorage.clear(); // restarted: numbers are handed out again, in another order

  const other = render(view(-1000, 'ss_b'));
  await settle();
  expect(box(other.container).value).toBe('');
  other.unmount();
  const own = render(view(-1001, 'ss_a'));
  await settle();
  expect(box(own.container).value).toBe('for chat A');
});

it('ignores text an older version saved under a number', async () => {
  localStorage.setItem('spacron_chat_draft_-1000', JSON.stringify({ text: 'whose?', attachments: [] }));
  localStorage.setItem('spacron_structured_inflight_-1000', JSON.stringify({ text: 'whose?', at: 1 }));
  const { container } = render(view(-1000, 'ss_a'));
  await act(async () => { await new Promise((done) => setTimeout(done, 1000)); });
  expect(box(container).value).toBe('');
  expect(container.textContent).not.toContain('whose?');
});

it('offers a message that was still being sent only in its own chat', async () => {
  localStorage.setItem('spacron_structured_inflight_ss_a', JSON.stringify({ text: 'never arrived', at: 1 }));
  const other = render(view(-1000, 'ss_b'));
  await act(async () => { await new Promise((done) => setTimeout(done, 1000)); });
  expect(other.container.textContent).not.toContain('never arrived');
  other.unmount();
  const own = render(view(-1001, 'ss_a'));
  await act(async () => { await new Promise((done) => setTimeout(done, 1000)); });
  expect(own.container.textContent).toContain('never arrived');
});

it('keeps each chat its own text when one pane changes chats', async () => {
  writeChatDraft('ss_b', { text: 'for chat B', attachments: [] });
  const { container, rerender } = render(view(5, 'ss_a'));
  type(container, 'for chat A');
  rerender(view(5, 'ss_b'));
  await settle();
  expect(box(container).value).toBe('for chat B');
  expect(readChatDraft('ss_a')?.text).toBe('for chat A');
  expect(readChatDraft('ss_b')?.text).toBe('for chat B');
});

it('moves typed text along when a terminal chat gets its record', async () => {
  const { container, rerender } = render(view(5));
  type(container, 'typed early');
  await settle();
  expect(readChatDraft(5)?.text).toBe('typed early');
  rerender(view(5, 'ss_a'));
  await settle();
  expect(box(container).value).toBe('typed early');
  expect(readChatDraft('ss_a')?.text).toBe('typed early');
  expect(readChatDraft(5)).toBeNull();
});
