import { beforeEach, expect, it, vi } from 'vitest';

const storageData = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => storageData.get(key) ?? null,
  setItem: (key: string, value: string) => { storageData.set(key, value); },
  removeItem: (key: string) => { storageData.delete(key); },
};
Object.assign(globalThis, {
  window: { localStorage: localStorageMock, addEventListener: () => {} },
  localStorage: localStorageMock,
});

const providerState = vi.hoisted(() => ({
  states: new Map<number, any>(),
  close: vi.fn(async () => {}),
}));

vi.mock('$lib/services/structured-chat/registry', () => ({
  structuredChatProvider: () => ({
    label: 'Claude Code',
    get: (paneId: number) => providerState.states.get(paneId) ?? null,
    subscribe: () => () => {},
    close: providerState.close,
    start: vi.fn(async () => {}),
    conversationId: (paneId: number) => providerState.states.get(paneId)?.threadId ?? null,
  }),
}));

const {
  __resetSessionStoreForTests,
  attachStandaloneRecordToPane,
  createStandaloneStructuredRecord,
  exportStructuredRecordForHandover,
  importHandedOverStructuredRecord,
  recordItemsSnapshot,
  structuredSessions,
} = await import('./session-store');
const { get } = await import('$lib/stores/storeCompat');

beforeEach(() => {
  storageData.clear();
  providerState.states.clear();
  providerState.close.mockClear();
  __resetSessionStoreForTests();
});

it('hands a chat record and its journal over cleanly, and ignores duplicate imports', async () => {
  const created = createStandaloneStructuredRecord({ provider: 'claude', fromPill: true });
  const paneId = -1001;
  providerState.states.set(paneId, {
    status: 'ready',
    threadId: 'native-thread-1',
    model: 'claude-sonnet-4-6',
    effort: 'low',
    access: 'full-access',
    models: [],
    approvals: [],
    items: [
      { id: 'u1', kind: 'user', text: 'Open Notepad' },
      { id: 'a1', kind: 'assistant', text: 'Opened Notepad for you.' },
    ],
  });
  await attachStandaloneRecordToPane(paneId, created.id, { startProvider: true });

  const bundle = await exportStructuredRecordForHandover(created.id);
  expect(bundle).not.toBeNull();
  expect(bundle!.wasBusy).toBe(false);
  expect(bundle!.record.fromPill).toBeUndefined();
  expect(bundle!.record.nativeSessionId).toBe('native-thread-1');
  expect(providerState.close).toHaveBeenCalledWith(paneId);
  // Source page no longer holds the record.
  expect(get(structuredSessions)[created.id]).toBeUndefined();

  // Simulate importing into the receiving (main) page.
  __resetSessionStoreForTests();
  expect(importHandedOverStructuredRecord(bundle!)).toBe(true);
  const adopted = get(structuredSessions)[created.id];
  expect(adopted).toBeDefined();
  expect(adopted.fromPill).toBeUndefined();
  expect(adopted.nativeSessionId).toBe('native-thread-1');
  const items = recordItemsSnapshot(created.id);
  expect(items.filter((i) => i.kind === 'user').map((i) => i.text)).toEqual(['Open Notepad']);
  expect(items.filter((i) => i.kind === 'assistant').map((i) => i.text)).toEqual(['Opened Notepad for you.']);

  // Duplicate delivery does not duplicate messages.
  expect(importHandedOverStructuredRecord(bundle!)).toBe(true);
  expect(recordItemsSnapshot(created.id)).toHaveLength(items.length);
});

it('hands over a chat in the middle of a reply with a notice and no lost messages', async () => {
  const created = createStandaloneStructuredRecord({ provider: 'claude', fromPill: true });
  const paneId = -1002;
  providerState.states.set(paneId, {
    status: 'working',
    threadId: null,
    model: 'claude-sonnet-4-6',
    effort: 'low',
    access: 'ask',
    models: [],
    approvals: [],
    items: [
      { id: 'u1', kind: 'user', text: 'Check my inbox' },
      { id: 'a1', kind: 'assistant', text: 'Looking at your browser now…' },
    ],
  });
  await attachStandaloneRecordToPane(paneId, created.id, { startProvider: true });

  const bundle = await exportStructuredRecordForHandover(created.id);
  expect(bundle).not.toBeNull();
  expect(bundle!.wasBusy).toBe(true);
  expect(bundle!.record.seedContext).toBe(true);

  __resetSessionStoreForTests();
  importHandedOverStructuredRecord(bundle!);
  const items = recordItemsSnapshot(created.id);
  expect(items.some((i) => i.text === 'Check my inbox')).toBe(true);
  expect(items.some((i) => i.text === 'Looking at your browser now…')).toBe(true);
  expect(items.some((i) => i.text.includes('Opened from Dash while working'))).toBe(true);
});
