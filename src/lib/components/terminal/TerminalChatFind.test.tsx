// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

vi.hoisted(() => {
  for (const name of ['localStorage', 'sessionStorage']) {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, name, { configurable: true, value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    } });
  }
});

import TerminalChatView from './TerminalChatView';
import { FindBar } from './TerminalChatRich';
import { createStandaloneStructuredRecord } from '$lib/services/structured-chat/session-store';
import { chatFindRequest } from '$lib/stores/projectListChatOpen';
import { get } from '$lib/stores/storeCompat';

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } } as unknown as typeof IntersectionObserver;
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo ??= () => {};
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.CSS ??= { escape: (value: string) => value } as unknown as typeof CSS;
});
afterEach(cleanup);

const field = (root: HTMLElement) => root.querySelector<HTMLInputElement>('.tcr-find input');
const count = (root: HTMLElement) => root.querySelector('.tcr-find-count')?.textContent;

it('opens the find bar with the searched text, only in the chat that was picked', async () => {
  const { id } = createStandaloneStructuredRecord({ provider: 'codex', cwd: '.' } as never);
  const { container } = render(<TerminalChatView sessionId={-1000} savedThreadId={id} agentPreset="codex" structuredAgent="codex"
    isRunning={false} standalone lazyStart />);
  await act(async () => { chatFindRequest.set({ recordId: 'ss_other', query: 'login' }); });
  expect(field(container)).toBeNull();
  await act(async () => { chatFindRequest.set({ recordId: id, query: 'login' }); });
  expect(field(container)?.value).toBe('login');
  expect(get(chatFindRequest)).toBeNull();
});

it('starts at the first message with the text, not at a step that also has it', () => {
  const root = document.createElement('div');
  root.innerHTML = '<div>ran fix login</div><div class="terminal-chat-md"><p>Now fix\nlogin please</p></div>';
  const searched = render(<FindBar root={root} revision={0} onClose={() => {}} initialQuery="fix login" />);
  expect(count(searched.container)).toBe('2 of 2');
});
