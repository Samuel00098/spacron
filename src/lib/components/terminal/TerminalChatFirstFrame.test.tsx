// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { useLayoutEffect, type ReactNode } from 'react';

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

const reading = vi.hoisted(() => ({ id: '', arrive: () => {} }));
vi.mock('$lib/services/structured-chat/session-store', async (original) => ({
  ...await original<typeof import('$lib/services/structured-chat/session-store')>(),
  savedJournalPending: (id: string) => reading.id === id,
  loadSavedJournal: (id: string) => reading.id === id
    ? new Promise<void>((resolve) => { reading.arrive = () => { reading.id = ''; resolve(); }; })
    : Promise.resolve(),
}));

import TerminalChatView from './TerminalChatView';
import { writeChatDraft } from '$lib/services/structured-chat/drafts';
import { setStructuredChatHistory } from '$lib/services/structured-chat/panes';

let root: Root;
let host: HTMLDivElement;
beforeAll(() => {
  // What is on the page straight after a commit is what the first paint shows,
  // so nothing here may wait for later effects the way act() does.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } } as unknown as typeof IntersectionObserver;
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo ??= () => {};
  globalThis.CSS ??= { escape: (value: string) => value } as unknown as typeof CSS;
});
beforeEach(() => {
  localStorage.clear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { root.unmount(); host.remove(); });

/** Runs once the commit and its layout updates are in, before the browser could
    paint and before any passive effect. */
function BeforePaint({ id, then, children }: { id: string; then: () => void; children: ReactNode }) {
  useLayoutEffect(() => { queueMicrotask(then); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return children;
}
const show = (pane: number, id: string, check: () => void) => new Promise<void>((resolve, reject) => {
  const then = () => { try { check(); resolve(); } catch (error) { reject(error); } };
  root.render(
    <BeforePaint id={id} then={then}>
      <TerminalChatView key={id} sessionId={pane} savedThreadId={id} agentPreset="codex" structuredAgent="codex" isRunning={false} standalone lazyStart />
    </BeforePaint>,
  );
});
const history = (text: string) => [
  { id: `u-${text}`, kind: 'user' as const, text: `Ask ${text}`, time: null },
  { id: `a-${text}`, kind: 'assistant' as const, text: `Reply ${text}`, time: null },
];

it('shows the other chat whole in the first frame after a switch', async () => {
  setStructuredChatHistory(-1, history('one') as never);
  setStructuredChatHistory(-2, history('two') as never);
  writeChatDraft('ss_one', { text: 'draft one', attachments: [] });
  writeChatDraft('ss_two', { text: 'draft two', attachments: [] });
  const box = () => host.querySelector<HTMLTextAreaElement>('textarea')!.value;

  await show(-1, 'ss_one', () => {
    expect(host.textContent).toContain('Ask one');
    expect(box()).toBe('draft one');
  });
  await show(-2, 'ss_two', () => {
    expect(host.textContent).toContain('Ask two');
    expect(host.textContent).not.toContain('Ask one');
    expect(host.querySelector('.terminal-chat-loading')).toBeNull();
    expect(host.querySelector('.is-new-thread')).toBeNull();
    expect(host.querySelector('.terminal-chat-watermark.is-entering')).toBeNull();
    expect(box()).toBe('draft two');
  });
  await show(-1, 'ss_one', () => expect(box()).toBe('draft one'));
});

it('does not lay a chat out as a new one while its messages are read from disk', async () => {
  reading.id = 'ss_disk';
  await show(-3, 'ss_disk', () => {
    expect(host.querySelector('.is-new-thread')).toBeNull();
    expect(host.querySelector('.terminal-chat-watermark.is-entering')).toBeNull();
  });
  setStructuredChatHistory(-3, history('disk') as never);
  reading.arrive();
  await vi.waitFor(() => expect(host.textContent).toContain('Ask disk'));
  expect(host.querySelector('.terminal-chat-loading')).toBeNull();
});
