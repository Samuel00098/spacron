// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

vi.hoisted(() => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    },
  });
});

import TerminalChatView from './TerminalChatView';
import { setStructuredChatHistory } from '$lib/services/structured-chat/panes';
import { recordChatNotice, structuredSessions, type StructuredSessionRecord } from '$lib/services/structured-chat/session-store';

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } } as unknown as typeof IntersectionObserver;
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo ??= () => {};
  globalThis.CSS ??= { escape: (value: string) => value } as unknown as typeof CSS;
});
afterEach(cleanup);

function record(id: string, patch: Partial<StructuredSessionRecord>): void {
  structuredSessions.update((all) => ({
    ...all,
    [id]: {
      id, provider: 'codex', preset: 'codex', nativeSessionId: null, cwd: 'C:/x', projectId: null, origin: 'chat', view: 'chat',
      lifecycle: 'detached', title: 'New thread', titleAuto: true, standalone: true, handoffFrom: null, handoffTo: [],
      createdAt: 1, updatedAt: 1, ...patch,
    } as unknown as StructuredSessionRecord,
  }));
}

/** Every position the composer took from the first frame on. */
async function positions(id: string, lazyStart: boolean): Promise<boolean[]> {
  const seen: boolean[] = [];
  const read = (root: ParentNode) => seen.push(root.querySelector('.terminal-chat-view')!.classList.contains('is-new-thread'));
  const props = { sessionId: -77, agentPreset: 'codex', structuredAgent: 'codex' as const, isRunning: false, standalone: true, savedThreadId: id };
  const observer = new MutationObserver(() => read(document));
  observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  const { container, rerender } = render(<TerminalChatView {...props} lazyStart={lazyStart} />);
  expect(container.querySelector<HTMLElement>('.terminal-chat-scroll')?.style.getPropertyValue('--tc-overlap')).toBe('0px');
  read(container);
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  rerender(<TerminalChatView {...props} lazyStart={!lazyStart} />);
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  read(container);
  observer.disconnect();
  return seen;
}

it('keeps the composer at the bottom while a saved conversation loads', async () => {
  record('used', { nativeSessionId: 'native', titleAuto: false });
  recordChatNotice('used', 'Saved message');
  for (const lazy of [true, false]) {
    expect(new Set(await positions('used', lazy))).toEqual(new Set([false]));
    cleanup();
  }
});

it('keeps the composer in the middle of an unused chat its agent already opened', async () => {
  record('fresh', { nativeSessionId: 'native' });
  for (const lazy of [true, false]) {
    expect(new Set(await positions('fresh', lazy))).toEqual(new Set([true]));
    cleanup();
  }
});

it('shows the handover card on the pick itself, without moving the composer', async () => {
  record('switch', { nativeSessionId: 'native', titleAuto: false, model: 'one' });
  const item = (kind: 'user' | 'assistant', text: string) => ({ id: text, kind, text });
  setStructuredChatHistory(-78, [item('user', 'Question'), item('assistant', 'Answer')]);
  recordChatNotice('switch', 'Saved message');
  const { container } = render(
    <TerminalChatView sessionId={-78} agentPreset="codex" structuredAgent="codex" isRunning standalone lazyStart savedThreadId="switch" />,
  );
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  expect(container.querySelector('.terminal-chat-switch-card')).toBeNull();
  await act(async () => {
    setStructuredChatHistory(-78, [item('user', 'Question'), item('assistant', 'Answer'), {
      id: 'swap', kind: 'notice', text: 'Switched',
      agentSwitch: { from: { command: 'claude', name: 'Claude Code' }, to: { command: 'codex', name: 'Codex' }, carriesContext: true },
    }]);
    await new Promise((done) => setTimeout(done, 50));
  });
  expect(container.querySelector('.terminal-chat-switch-card')?.textContent).toContain('Context handed over to Codex');
  expect(container.querySelector('.terminal-chat-view')!.classList.contains('is-new-thread')).toBe(false);
});
