import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const KEY = 'spacron_structured_journal:a';
const h = vi.hoisted(() => {
  const data = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  Object.assign(globalThis, { window: { localStorage, addEventListener: () => {} }, localStorage });
  return { data, idb: new Map<string, string>(), gate: Promise.resolve() as Promise<void>, release: () => {}, fail: () => {} };
});

vi.mock('$lib/services/idb-kv', () => ({
  idbAvailable: () => true,
  requestPersistentStorage: () => {},
  idbGet: async (key: string) => { await h.gate; return h.idb.get(key) ?? null; },
  idbSet: async (key: string, value: string) => { h.idb.set(key, value); },
  idbDelete: async (key: string) => { h.idb.delete(key); },
}));

const LIMIT = `Claude AI usage limit reached|${Math.floor(Date.now() / 1000) + 3600}`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const texts = (journal: string) => {
  const parsed = JSON.parse(journal) as { base: { items: { text: string }[] }; events: { payload: { item?: { text: string } } }[] };
  return [...parsed.base.items, ...parsed.events.flatMap((event) => event.payload.item ?? [])].map((item) => item.text);
};

let running: typeof import('./session-store') | null = null;

/** The app just started: the chat's messages are on disk, and reading them is slow. */
async function start() {
  // The last test's store may still have a delayed save waiting, to the same names.
  running?.flushSessionStore();
  vi.resetModules();
  h.data.clear();
  h.idb.clear();
  h.gate = new Promise<void>((resolve, reject) => { h.release = resolve; h.fail = () => reject(new Error('disk')); });
  const { StructuredEventJournal } = await import('./event-journal');
  const saved = new StructuredEventJournal('a', 'claude');
  saved.record([
    { type: 'user.message', payload: { item: { id: 'u1', kind: 'user', text: 'hello' } } },
    { type: 'notice', payload: { item: { id: 'n1', kind: 'notice', text: LIMIT } } },
  ]);
  h.idb.set(KEY, JSON.stringify(saved.toJSON()));
  h.data.set('spacron_structured_sessions', JSON.stringify({
    a: {
      id: 'a', provider: 'claude', listChat: true, projectId: 'p', cwd: 'C:/app', view: 'chat', lifecycle: 'detached',
      origin: 'chat', title: 'Settled chat', createdAt: 1, updatedAt: 2, lastSeq: 2, settledAt: 5, handoffTo: [],
    },
  }));
  running = await import('./session-store');
  return running;
}

describe('a chat used before its saved messages are read back', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('keeps a settled conversation and its messages across restart with over 50 newer chats', async () => {
    const store = await start();
    h.release();
    await new Promise<void>((resolve) => store.whenJournalsLoaded(resolve));
    store.structuredSessions.update((records) => {
      const next = { ...records };
      for (let i = 0; i < 75; i++) {
        const id = 'new-' + i;
        next[id] = { ...records.a, id, title: id, updatedAt: 100 + i, lastSeq: 0 };
      }
      return next;
    });
    store.flushSessionStore();
    vi.resetModules();
    running = await import('./session-store');
    const restarted = running;
    await new Promise<void>((resolve) => restarted.whenJournalsLoaded(resolve));
    expect(restarted.listProjectListChatRecords('p')).toHaveLength(76);
    expect(get(restarted.structuredSessions).a.settledAt).toBe(5);
    expect(restarted.recordItemsSnapshot('a').map((item) => item.id)).toEqual(['u1', 'n1']);
  });

  it('shows its messages once they arrive, though it was read too early', async () => {
    const store = await start();
    expect(store.recordItemsSnapshot('a')).toEqual([]);
    h.release();
    await settle();
    expect(store.recordItemsSnapshot('a').map((item) => item.id)).toEqual(['u1', 'n1']);
  });

  it('does not count loading an old chat as new activity, so it stays settled', async () => {
    const store = await start();
    store.recordItemsSnapshot('a');
    h.release();
    await settle();
    expect(store.recordItemsSnapshot('a')).toHaveLength(2);
    expect(get(store.structuredSessions).a.updatedAt).toBe(2);
  });

  it('never saves over them, and keeps what was added meanwhile', async () => {
    const store = await start();
    store.syncTerminalTranscriptIntoRecord('a', [{ id: 'u2', kind: 'user', text: 'early message' }]);
    store.flushSessionStore();
    expect(texts(h.idb.get(KEY)!)).toEqual(['hello', LIMIT]);
    h.release();
    await settle();
    store.flushSessionStore();
    await settle();
    expect(texts(h.idb.get(KEY)!)).toEqual(['hello', LIMIT, 'early message']);
  });

  it('waits for them before showing the chat', async () => {
    const store = await start();
    const { structuredChatHistory } = await import('./panes');
    const attached = store.attachStandaloneRecordToPane(-1000, 'a', { startProvider: false });
    h.release();
    expect(await attached).toBe(true);
    expect(get(structuredChatHistory)[-1000].map((item) => item.id)).toEqual(['u1', 'n1']);
  });

  it('leaves the saved copy alone when it cannot be read', async () => {
    const store = await start();
    store.syncTerminalTranscriptIntoRecord('a', [{ id: 'u2', kind: 'user', text: 'early message' }]);
    h.fail();
    await settle();
    store.flushSessionStore();
    expect(texts(h.idb.get(KEY)!)).toEqual(['hello', LIMIT]);
  });

  it('does not bring back a chat deleted meanwhile', async () => {
    const store = await start();
    await store.deleteStandaloneStructuredRecord('a');
    h.release();
    await settle();
    expect(get(store.structuredSessions).a).toBeUndefined();
    expect(h.idb.has(KEY)).toBe(false);
  });

  it('tells the usage-limit check when every chat is readable', async () => {
    const store = await start();
    const seen: number[] = [];
    store.whenJournalsLoaded(() => seen.push(store.recordItemsSnapshot('a').length));
    await settle();
    expect(seen).toEqual([]);
    h.release();
    await settle();
    expect(seen).toEqual([2]);
  });
});

it("keeps the main window's chats and Dash's apart, though both save and delete", async () => {
  const main = await start();
  h.release();
  await settle();
  main.flushSessionStore();
  await settle();
  const saved = () => [h.data.get('spacron_structured_sessions'), h.idb.get(KEY)];
  const before = saved();
  vi.resetModules();
  vi.doMock('$lib/platform/page', () => ({ APP_PAGE: 'dash' }));
  try {
    const dash = await import('./session-store');
    await settle();
    expect(get(dash.structuredSessions)).toEqual({});
    // The same id on purpose: even then nothing may be shared.
    const chat = { ...get(main.structuredSessions).a, title: 'Dash', lastSeq: 0 };
    dash.structuredSessions.set({ a: chat });
    dash.syncTerminalTranscriptIntoRecord('a', [{ id: 'd1', kind: 'user', text: 'open Chrome' }]);
    dash.flushSessionStore();
    await settle();
    expect(saved()).toEqual(before);
    const dashChats = h.data.get('spacron_dash_structured_sessions');
    const dashMessages = h.idb.get('spacron_dash_structured_journal:a');
    expect(dashChats).toContain('Dash');
    expect(dashMessages).toContain('open Chrome');

    main.flushSessionStore();
    expect(await main.deleteStandaloneStructuredRecord('a')).toBe(true);
    await settle();
    expect(h.idb.has(KEY)).toBe(false);
    expect(h.data.get('spacron_dash_structured_sessions')).toBe(dashChats);
    expect(h.idb.get('spacron_dash_structured_journal:a')).toBe(dashMessages);
  } finally {
    vi.doUnmock('$lib/platform/page');
  }
});

it('says a chat is still being read until its messages are in', async () => {
  const store = await start();
  expect(store.savedJournalPending('a')).toBe(true);
  h.release();
  await store.loadSavedJournal('a');
  expect(store.savedJournalPending('a')).toBe(false);
  expect(store.recordItemsSnapshot('a').map((item) => item.text)).toContain('hello');
});
