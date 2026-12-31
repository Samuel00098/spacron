import { buildProjectBriefMessage } from '$lib/services/orchestrator/agent-charter';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chatAutoNames, standaloneChatDefaultAccess } from '$lib/stores/chatViewSettings';

const env = vi.hoisted(() => {
  const data = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  (globalThis as unknown as { window: unknown }).window = { localStorage, addEventListener: () => {} };
  return { data };
});

const fake = vi.hoisted(() => {
  type Listener = () => void;
  const states = new Map<number, any>();
  const listeners = new Set<Listener>();
  const providerFor = (agent: string, label: string) => ({
    agent,
    label,
    get: (id: number) => states.get(id) ?? null,
    subscribe: (listener: Listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    start: vi.fn(async (id: number) => {
      states.set(id, { status: 'ready', error: null, items: [], models: [], model: null, effort: null, access: 'ask', threadId: agent === 'codex' ? 'thread-9' : `${agent}-thread-9`, approvals: [], contextUsed: null, contextWindow: null });
      listeners.forEach((l) => l());
    }),
    close: vi.fn(async (id: number) => { states.delete(id); listeners.forEach((l) => l()); }),
    setModel: vi.fn(),
    setEffort: vi.fn(),
    answerApproval: vi.fn(async (id: number, requestId: string | number) => {
      const s = states.get(id);
      states.set(id, { ...s, approvals: s.approvals.filter((a: { requestId: string | number }) => a.requestId !== requestId) });
      listeners.forEach((l) => l());
    }),
    conversationId: (id: number) => states.get(id)?.threadId ?? null,
    resumeTurn: vi.fn(async (id: number) => {
      const s = states.get(id);
      if (s) states.set(id, { ...s, status: 'working', error: null, stoppedTurn: null });
      listeners.forEach((l) => l());
    }),
  });
  const provider = providerFor('codex', 'Codex');
  const claudeProvider = providerFor('claude', 'Claude Code');
  const openCodeProvider = providerFor('opencode', 'OpenCode');
  const set = (id: number, patch: Record<string, unknown>) => {
    states.set(id, { ...(states.get(id) ?? {}), ...patch });
    listeners.forEach((l) => l());
  };
  return { provider, claudeProvider, openCodeProvider, states, set };
});

const terminal = vi.hoisted(() => ({ sessions: [] as { id: number; isRunning: boolean; agentPreset?: string | null; title?: string }[], nextPane: 50 }));

vi.mock('$lib/stores/workspace', () => ({}));
vi.mock('$lib/react/useStore', () => ({ useStore: () => ({}) }));
vi.mock('$lib/stores/agentAccounts', () => ({
  accountsState: { subscribe: (fn: (v: unknown) => void) => { fn({ accounts: [{ provider: 'codex', id: 'work', active: true }] }); return () => {}; } },
  activeAccount: (state: { accounts: { provider: string; id: string; active: boolean }[] }, provider: string) =>
    state.accounts.find((a) => a.provider === provider && a.active) ?? null,
}));
vi.mock('$lib/stores/terminal', () => {
  return {
    sessions: { subscribe: (fn: (v: unknown) => void) => { fn(terminal.sessions); return () => {}; } },
    allProjectSessions: { subscribe: (fn: (v: unknown[]) => void) => { fn([]); return () => {}; } },
    getSessionRoot: () => '/repo',
    getActiveTerminalProjectId: () => 'proj',
    createTerminalSession: vi.fn(async () => terminal.nextPane++),
    updateSessionTitle: vi.fn(),
    getAgentDisplayName: (preset: string) => (preset === 'claude' ? 'Claude Code' : preset),
    activeSessionId: { subscribe: (fn: (v: unknown) => void) => { fn(null); return () => {}; } },
    setActiveSession: vi.fn(),
  };
});
vi.mock('./panes', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  const structuredChatPanes = writable<Record<number, string>>({});
  const structuredChatHistory = writable<Record<number, unknown[]>>({});
  const newChats = new Set<number>();
  const presets = new Map<number, string>();
  return {
    structuredChatPanes,
    structuredChatHistory,
    isNewStructuredChatPane: (id: number) => newChats.has(id),
    markStructuredChatPane: (id: number, agent: string, preset?: string, origin?: 'chat') => {
      presets.set(id, preset ?? agent);
      if (origin === 'chat') newChats.add(id);
      else newChats.delete(id);
      structuredChatPanes.update((p) => ({ ...p, [id]: agent }));
    },
    forgetStructuredChatPane: (id: number) => structuredChatPanes.update((p) => { const n = { ...p }; delete n[id]; return n; }),
    setStructuredChatHistory: (id: number, items: unknown[]) => structuredChatHistory.update((h) => ({ ...h, [id]: items })),
    structuredChatPreset: (id: number) => presets.get(id) ?? null,
    commandForStructuredAgent: (agent: string) => (agent === 'antigravity' ? 'agy' : agent === 'cursor' ? 'cursor-agent' : agent),
    markStructuredChatUnread: vi.fn(),
  };
});
vi.mock('$lib/services/terminal-chat-commands', () => ({ forgetChatCommands: vi.fn() }));
vi.mock('$lib/services/terminal-chat-queue', () => ({ clearQueue: vi.fn() }));
vi.mock('./registry', () => ({
  structuredChatProvider: (agent: string) => (agent === 'opencode' ? fake.openCodeProvider : agent === 'codex' ? fake.provider : agent === 'claude' ? fake.claudeProvider : null),
}));
// The store rebuilds a pane's subagent panel from the record; its engine pulls
// in the terminal and MCP bridges, which this test does not stand up.
vi.mock('./mcp-subagents', () => ({ restoreMcpSubagents: vi.fn() }));
const titles = vi.hoisted(() => ({ provider: vi.fn(async () => 'From provider'), agent: vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => '') }));
vi.mock('$lib/stores/chatThreads', () => ({ generateAiThreadTitle: titles.provider, cleanGeneratedTitle: (raw: string) => raw.trim() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: titles.agent }));

import { get } from '$lib/stores/storeCompat';
import * as panes from './panes';
import { clearPaneContext, paneWireText } from '$lib/services/side-chat-context';
import {
  __resetSessionStoreForTests,
  adoptConvertedPane,
  answerStructuredApproval,
  claimClosedChat,
  claimConvertedSession,
  clearStructuredConversation,
  flushSessionStore,
  forkStructuredSession,
  approvalReceipts,
  archiveStructuredRecord,
  archiveStructuredSession,
  clearStructuredGoal,
  setStructuredGoal,
  hydrateStructuredHistory,
  listArchivedSessions,
  listStructuredSessions,
  markSubagentRecord,
  openChatRecords,
  openStructuredRecordBeside,
  replayStructuredEvents,
  restoreStructuredInChat,
  resumeStoppedTurn,
  resumeStructuredSessionInPane,
  rewindStructuredSession,
  recordForPane,
  reconnectStructuredSession,
  bindStructuredAccount,
  restoreStructuredSessions,
  startSessionStore,
  structuredSessionHistory,
  structuredSessions,
  attachStandaloneRecordToPane,
  createProjectListChatRecord,
  listProjectListChatRecords,
  createStandaloneStructuredRecord,
  listStandaloneStructuredRecords,
  revealPillChat,
  updateStandaloneStructuredRecord,
  deleteStandaloneStructuredRecord,
  migrateLegacyStandaloneRecords,
  pruneStructuredSessions,
  recordItemsSnapshot,
  switchStructuredAgent,
} from './session-store';

const tick = () => new Promise((resolve) => setTimeout(resolve, 80));

describe('structured session store', () => {
  beforeEach(() => {
    __resetSessionStoreForTests();
    panes.structuredChatPanes.set({});
    fake.states.clear();
    env.data.clear();
    terminal.sessions = [];
    startSessionStore();
  });

  it('keeps sidebar order when visiting a chat and clearing the previous completion badge', () => {
    const older = createStandaloneStructuredRecord({ updatedAt: 10 });
    const newer = createStandaloneStructuredRecord({ updatedAt: 20 });
    updateStandaloneStructuredRecord(older.id, { lastVisitedAt: Date.now() });
    expect(listStandaloneStructuredRecords().map(r => r.id)).toEqual([newer.id, older.id]);
    const visit = Date.now();
    updateStandaloneStructuredRecord(older.id, { lastVisitedAt: visit, settledAt: visit });
    expect(get(structuredSessions)[older.id]).toMatchObject({ updatedAt: 10, settledAt: visit });
    updateStandaloneStructuredRecord(newer.id, { lastCompletedAt: null });
    expect(get(structuredSessions)[newer.id].updatedAt).toBe(20);
    updateStandaloneStructuredRecord(older.id, { lastCompletedAt: Date.now() });
    expect(listStandaloneStructuredRecords()[0].id).toBe(older.id);
  });

  it('applies the no-project chat access default only when creating a new chat', () => {
    const existing = createStandaloneStructuredRecord({ provider: 'codex' });
    standaloneChatDefaultAccess.set('ask');
    try {
      const created = createStandaloneStructuredRecord({ provider: 'codex' });
      expect(created.access).toBe('ask');
      expect(get(structuredSessions)[existing.id].access).toBe('full-access');
    } finally {
      standaloneChatDefaultAccess.set('full-access');
    }
  });

  it('expires standalone sessions independently and keeps pinned chats', () => {
    const expired = createStandaloneStructuredRecord({ updatedAt: 1 });
    const pinned = createStandaloneStructuredRecord({ updatedAt: 1, pinned: true });
    const recent = createStandaloneStructuredRecord({ updatedAt: 20 });
    const snoozed = createStandaloneStructuredRecord({ updatedAt: 1 });
    structuredSessions.update((all) => ({ ...all, [snoozed.id]: { ...all[snoozed.id], snoozedUntil: 50 } }));
    expect(pruneStructuredSessions(10, false)).toBe(0);
    expect(pruneStructuredSessions(10, true)).toBe(1);
    expect(get(structuredSessions)[expired.id]).toBeUndefined();
    expect(get(structuredSessions)[pinned.id]).toBeDefined();
    expect(get(structuredSessions)[recent.id]).toBeDefined();
    expect(get(structuredSessions)[snoozed.id]).toBeDefined();
  });

  it('says a chat waits on the user, not done, while a question is open', async () => {
    const { agentTurnStates } = await import('$lib/stores/agentTurnState');
    const { noteTurnReport } = await import('./turn-reports');
    const phase = () => get(agentTurnStates)[1]?.phase;
    const user = { id: 'u', kind: 'user', text: 'hello' };
    terminal.sessions = [{ id: 1, isRunning: true }];
    fake.set(1, { status: 'ready', error: null, items: [], models: [], model: 'gpt', effort: null, access: 'ask', threadId: null, approvals: [], contextUsed: null, contextWindow: null });
    panes.markStructuredChatPane(1, 'codex');
    const turn = async (text: string) => {
      fake.set(1, { status: 'working', items: [user], approvals: [] });
      await tick();
      expect(phase()).toBe('working');
      return async () => {
        fake.set(1, { status: 'ready', items: [user, { id: 'a', kind: 'assistant', text }], approvals: [] });
        await tick();
      };
    };

    // Asked through the protocol, mid-turn.
    let end = await turn('Built it.');
    fake.set(1, { approvals: [{ requestId: 0, kind: 'other', title: 'Which?', detail: null, questions: [] }] });
    await tick();
    expect(phase()).toBe('blocked');
    await end();
    expect(phase()).toBe('finished');

    // Asked in the reply itself, which opens a question card; the agent's own "done" does not hide it.
    end = await turn('I found two ways.\n\nWhich option should I use?\n- Fast\n- Safe');
    noteTurnReport(1, 'done', 'All set');
    await end();
    expect(phase()).toBe('blocked');

    // Asked in prose the card cannot show, but reported.
    end = await turn('Tell me the name.');
    noteTurnReport(1, 'needs_input', 'What is the name?');
    await end();
    expect(phase()).toBe('blocked');

    // Saved with the chat, so a restart does not turn the open question into "Done".
    const { dismissAwaitingAnswer } = await import('./session-store');
    const waits = () => recordForPane(1)!.awaitingAnswer;
    expect(waits()).toBe(true);

    // A report never leaks into the next turn.
    end = await turn('Built it.');
    expect(waits()).toBe(false);
    await end();
    expect(phase()).toBe('finished');
    expect(waits()).toBe(false);

    // Skipping the question clears it too.
    end = await turn('Which option should I use?\n- Fast\n- Safe');
    await end();
    expect(waits()).toBe(true);
    dismissAwaitingAnswer(recordForPane(1)!.id);
    expect(waits()).toBe(false);
  });

  it('creates a record for a new structured pane and journals its conversation', async () => {
    terminal.sessions = [{ id: 1, isRunning: true }];
    fake.set(1, { status: 'ready', error: null, items: [], models: [], model: 'gpt', effort: null, access: 'ask', threadId: null, approvals: [], contextUsed: null, contextWindow: null });
    panes.markStructuredChatPane(1, 'codex');
    const record = recordForPane(1)!;
    expect(record.origin).toBe('chat');
    expect(record.projectId).toBe('proj');

    fake.set(1, { status: 'working', items: [{ id: 'u', kind: 'user', text: 'hello' }], threadId: 'thread-1' });
    await tick();
    fake.set(1, { status: 'ready', items: [{ id: 'u', kind: 'user', text: 'hello' }, { id: 'a', kind: 'assistant', text: 'hi there' }] });
    await tick();

    const updated = get(structuredSessions)[record.id];
    expect(updated.nativeSessionId).toBe('thread-1');
    expect(updated.turnId).toBe(`${record.id}:t1`);
    expect(updated.lastSeq).toBeGreaterThan(0);
    expect(structuredSessionHistory(record.id).items.map((i) => i.text)).toEqual(['hello', 'hi there']);

    flushSessionStore();
    expect(env.data.get('spacron_structured_journal:' + record.id)).toContain('hi there');
  });

  it('keeps a single spawn receipt after the child card is removed', async () => {
    const { recordSubagentSnapshot, subagentSpawnReceipts } = await import('./session-store');
    const record = createStandaloneStructuredRecord({ provider: 'codex' });
    const child = {
      id: 'child-1', parentSessionId: 10, agent: 'claude', assignment: 'Review the plan',
      status: 'running' as const, startedAt: 123,
    };
    recordSubagentSnapshot(record.id, [child]);
    recordSubagentSnapshot(record.id, [{ ...child, status: 'completed' }]);
    recordSubagentSnapshot(record.id, []);

    const updated = get(structuredSessions)[record.id];
    expect(updated.subagents).toEqual([]);
    expect(subagentSpawnReceipts(updated)).toEqual([
      expect.objectContaining({ id: child.id, agent: 'claude', assignment: 'Review the plan', startedAt: 123 }),
    ]);
  });

  it('anchors spawn receipts to the original prompt, including older receipts with no message ID', async () => {
    const { recordSubagentSnapshot, recordSubagentSpawnCommand, subagentSpawnReceipts } = await import('./session-store');
    const first = { id: 'first-prompt', kind: 'user' as const, text: 'Spawn a child', time: new Date(100).toISOString() };
    const second = { id: 'second-prompt', kind: 'user' as const, text: 'Another question', time: new Date(300).toISOString() };
    fake.set(41, ready({ items: [first, second] }));
    panes.markStructuredChatPane(41, 'codex');
    await tick();

    const record = recordForPane(41)!;
    const child = {
      id: 'child-1', parentSessionId: 41, agent: 'claude', assignment: 'Review the plan',
      status: 'running' as const, startedAt: 200,
    };
    recordSubagentSnapshot(record.id, [child]);
    recordSubagentSnapshot(record.id, []);
    const updated = recordForPane(41)!;
    expect(updated.subagentSpawnReceipts).toEqual([expect.objectContaining({ messageId: first.id })]);

    const legacy = { ...updated, subagentSpawnReceipts: [{ ...updated.subagentSpawnReceipts![0], messageId: undefined }] };
    expect(subagentSpawnReceipts(legacy)).toEqual([expect.objectContaining({ messageId: first.id })]);

    const command = { text: '/subagent claude Review the plan', output: 'Spawned Claude' };
    recordSubagentSpawnCommand(record.id, child, second.id, command);
    recordSubagentSnapshot(record.id, [child]);
    expect(recordForPane(41)?.subagentSpawnReceipts).toEqual([
      expect.objectContaining({ messageId: second.id, command }),
    ]);
  });

  it('saves a row for each provider-native subagent under the prompt that started it', async () => {
    const user = (id: string) => ({ id, kind: 'user' as const, text: id });
    const native = (id: string, status: 'running' | 'completed') => ({
      id, parentSessionId: 42, agent: 'codex', assignment: `Task ${id}`, status, startedAt: Date.now(),
    });
    fake.set(42, ready({ items: [user('p1')] }));
    panes.markStructuredChatPane(42, 'codex');
    fake.set(42, { status: 'working', subagents: [native('n1', 'running')] });
    await tick();
    fake.set(42, { items: [user('p1'), user('p2')], subagents: [native('n1', 'completed'), native('n2', 'running')] });
    await tick();
    // Finished and unknown to this conversation: left over from before a clear.
    fake.set(42, { subagents: [native('n1', 'completed'), native('n2', 'completed'), native('old', 'completed')] });
    await tick();
    expect(recordForPane(42)!.subagentSpawnReceipts).toEqual([
      expect.objectContaining({ id: 'n1', messageId: 'p1', native: true }),
      expect.objectContaining({ id: 'n2', messageId: 'p2', native: true }),
    ]);
  });

  it('marks a record closed when the pane is closed, and keeps it open across shutdown', async () => {
    fake.set(2, { status: 'ready', error: null, items: [], models: [], model: null, effort: null, access: 'ask', threadId: 't', approvals: [], contextUsed: null, contextWindow: null });
    panes.markStructuredChatPane(2, 'codex');
    const id = recordForPane(2)!.id;
    panes.forgetStructuredChatPane(2);
    expect(get(structuredSessions)[id].lifecycle).toBe('closed');
  });

  it('reclaims a closed launcher chat once for the same worktree and account', () => {
    terminal.sessions = [{ id: 42, isRunning: true, agentPreset: 'codex' }];
    fake.set(42, { status: 'ready', items: [{ id: 'u', kind: 'user', text: 'hello' }], threadId: 'thread-42', approvals: [], models: [], model: null, effort: null, access: 'ask', contextUsed: null, contextWindow: null });
    panes.markStructuredChatPane(42, 'codex', 'codex', 'chat');
    const record = recordForPane(42)!;
    expect(record.origin).toBe('chat');
    terminal.sessions = [];
    panes.forgetStructuredChatPane(42);
    expect(claimClosedChat('proj', 'codex', 'codex', record.cwd, 'other')).toBeNull();
    expect(claimClosedChat('proj', 'codex', 'codex', '/another/worktree')).toBeNull();
    expect(claimClosedChat('proj', 'codex', 'codex', record.cwd)?.id).toBe(record.id);
    expect(claimClosedChat('proj', 'codex', 'codex', record.cwd)).toBeNull();
  });

  describe('images of sent messages', () => {
    const png = 'data:image/png;base64,AA';
    const disk = new Map<string, string>();
    const history = (pane: number) => get(panes.structuredChatHistory)[pane];
    beforeEach(() => {
      disk.clear();
      titles.agent.mockImplementation(async (command: string, raw?: unknown) => {
        const args = raw as Record<string, string>;
        if (command === 'chat_image_save') {
          const file = `img-${args.dataUrl.at(-1)}.png`;
          disk.set(`${args.key}/${file}`, args.dataUrl);
          return file;
        }
        if (command === 'chat_image_load') {
          const data = disk.get(`${args.key}/${args.file}`);
          if (!data) throw new Error('missing');
          return data;
        }
        if (command === 'chat_visuals_copy') {
          await tick();
          for (const [path, data] of [...disk]) {
            if (path.startsWith(`${args.fromKey}/`)) disk.set(path.replace(args.fromKey, args.toKey), data);
          }
        }
        return '';
      });
      return () => { titles.agent.mockImplementation(async () => ''); };
    });
    const send = async (pane: number) => {
      fake.set(pane, { status: 'ready', error: null, items: [{ id: 'u', kind: 'user', text: 'look', images: [png] }], models: [], model: null, effort: null, access: 'ask', threadId: `thread-${pane}`, approvals: [], contextUsed: null, contextWindow: null });
      panes.markStructuredChatPane(pane, 'codex');
      await tick();
      await tick();
      return recordForPane(pane)!.id;
    };
    const restart = async () => {
      flushSessionStore();
      const saved = new Map(env.data);
      __resetSessionStoreForTests();
      panes.structuredChatPanes.set({});
      panes.structuredChatHistory.set({});
      fake.states.clear();
      for (const [key, value] of saved) env.data.set(key, value);
      structuredSessions.set(JSON.parse(env.data.get('spacron_structured_sessions')!));
    };

    it('come back after a restart, and no image bytes go in the journal', async () => {
      const id = await send(71);
      expect(recordItemsSnapshot(id)[0]).toMatchObject({ savedImages: ['img-A.png'], text: 'look\n[1 image attachment]' });
      await restart();
      expect([...env.data.values()].join()).not.toContain(png);
      await attachStandaloneRecordToPane(-71, id, { startProvider: false });
      await tick();
      expect(history(-71)[0]).toMatchObject({ text: 'look', images: [png] });
    });

    it('come along to a fork that opens before its files are copied', async () => {
      await send(72);
      const fork = await forkStructuredSession(72);
      await attachStandaloneRecordToPane(-72, fork!.id, { startProvider: false });
      expect(history(-72)[0].images).toBeUndefined();
      await tick();
      await tick();
      expect(history(-72)[0]).toMatchObject({ text: 'look', images: [png] });
    });

    it('leave the attachment line in place when the file is gone', async () => {
      const id = await send(73);
      disk.clear();
      await restart();
      await attachStandaloneRecordToPane(-73, id, { startProvider: false });
      await tick();
      expect(history(-73)[0].text).toBe('look\n[1 image attachment]');
      expect(history(-73)[0].images).toBeUndefined();
    });

    it('do not bring back the folder of a chat deleted while saving', async () => {
      titles.agent.mockClear();
      const pending = send(74);
      const save = titles.agent.getMockImplementation()!;
      titles.agent.mockImplementation(async (command: string, raw?: unknown) => {
        const args = raw as Record<string, string>;
        if (command === 'chat_image_save') structuredSessions.set({});
        return save(command, args);
      });
      await pending.catch(() => {});
      const { key } = titles.agent.mock.calls.find(([command]) => command === 'chat_image_save')![1] as { key: string };
      expect(titles.agent).toHaveBeenLastCalledWith('chat_visuals_delete', { key });
    });
  });

  it('restores an open chat record into a new pane with its history, resuming the native id', async () => {
    fake.set(3, { status: 'ready', error: null, items: [{ id: 'u', kind: 'user', text: 'remember me' }], models: [], model: 'gpt', effort: 'high', access: 'ask', threadId: 'thread-3', approvals: [], contextUsed: null, contextWindow: null });
    panes.markStructuredChatPane(3, 'codex');
    await tick();
    const id = recordForPane(3)!.id;
    flushSessionStore();

    // Simulate an app restart: memory is gone, storage remains.
    const saved = new Map(env.data);
    __resetSessionStoreForTests();
    panes.structuredChatPanes.set({});
    fake.states.clear();
    for (const [key, value] of saved) env.data.set(key, value);
    const { structuredSessions: fresh } = await import('./session-store');
    const records = JSON.parse(env.data.get('spacron_structured_sessions')!);
    const olderId = 'older-chat';
    records[olderId] = {
      ...records[id],
      id: olderId,
      nativeSessionId: 'older-thread',
      updatedAt: records[id].updatedAt - 1,
    };
    fresh.set(records);

    expect(await restoreStructuredSessions('proj')).toBe(1);
    const pane = Number(Object.keys(get(panes.structuredChatPanes))[0]);
    expect(recordForPane(pane)?.id).toBe(id);
    expect(fake.provider.start).toHaveBeenLastCalledWith(pane, '/repo', { resumeId: 'thread-3', access: 'ask', accountId: 'work', model: 'gpt', effort: 'high' });
    expect((get(panes.structuredChatHistory)[pane] as { text: string }[]).map((i) => i.text)).toEqual(['remember me']);
    expect(get(fresh)[olderId].lifecycle).toBe('closed');
    // Not restored twice.
    expect(await restoreStructuredSessions('proj')).toBe(0);
  });

  it.each(['reconnect', 'clear', 'rewind'] as const)('keeps the chat on its own model through %s', async (action) => {
    fake.set(6, { status: 'ready', error: null, items: [{ id: 'u', kind: 'user', text: 'hello' }], models: [], model: 'own-model', effort: 'high', access: 'ask', threadId: 'thread-6', approvals: [], contextUsed: null, contextWindow: null });
    panes.markStructuredChatPane(6, 'codex');
    await tick();
    fake.provider.start.mockClear();
    const run = { reconnect: reconnectStructuredSession, clear: clearStructuredConversation, rewind: rewindStructuredSession }[action];
    expect(await run(6)).toBe(true);
    expect(fake.provider.start).toHaveBeenCalledOnce();
    expect(fake.provider.start).toHaveBeenCalledWith(6, '/repo', expect.objectContaining({ model: 'own-model', effort: 'high' }));
  });

  it('makes every chat pane before any agent finishes, and starts the agents together', async () => {
    fake.set(3, { status: 'ready', error: null, items: [], models: [], model: null, effort: null, access: 'ask', threadId: 'thread-3', approvals: [], contextUsed: null, contextWindow: null });
    panes.markStructuredChatPane(3, 'codex');
    await tick();
    const id = recordForPane(3)!.id;
    flushSessionStore();
    const records = JSON.parse(env.data.get('spacron_structured_sessions')!);
    __resetSessionStoreForTests();
    panes.structuredChatPanes.set({});
    fake.states.clear();
    structuredSessions.set({
      [id]: records[id],
      other: { ...records[id], id: 'other', cwd: '/repo/other', nativeSessionId: 'thread-other' },
    });

    const release: (() => void)[] = [];
    const hang = () => new Promise<void>((resolve) => { release.push(resolve); });
    fake.provider.start.mockClear();
    fake.provider.start.mockImplementationOnce(hang).mockImplementationOnce(hang);
    const ready = vi.fn(() => Object.keys(get(panes.structuredChatPanes)).length);
    const restoring = restoreStructuredSessions('proj', ready);

    await vi.waitFor(() => expect(fake.provider.start).toHaveBeenCalledTimes(2));
    expect(ready).toHaveBeenCalledTimes(1);
    expect(ready).toHaveReturnedWith(2);
    release.forEach((resolve) => resolve());
    await restoring;
  });

  const ready = (patch: Record<string, unknown> = {}) => ({ status: 'ready', error: null, items: [], models: [], model: null, effort: null, access: 'ask', threadId: 't', approvals: [], contextUsed: null, contextWindow: null, ...patch });

  it.each([false, true])('recovers a missing Codex rollout while preserving journal history (has message: %s)', async (hasMessage) => {
    const pane = 43;
    const threadId = 'thread-missing';
    fake.set(pane, ready({ threadId, items: hasMessage ? [{ id: 'u', kind: 'user', text: 'Keep this message' }] : [] }));
    panes.markStructuredChatPane(pane, 'codex');
    fake.provider.start.mockImplementationOnce(async (id) => {
      fake.set(id, ready({ status: 'failed', threadId: null, error: 'no rollout found for thread id thread-missing' }));
    });

    expect(await reconnectStructuredSession(pane)).toBe(true);
    expect(fake.provider.start).toHaveBeenLastCalledWith(pane, '/repo', { access: 'ask', accountId: 'work', resumeId: null, model: null, effort: null });
    if (hasMessage) {
      expect(recordForPane(pane)?.restoredMode).toBe('journal-only');
      expect(recordForPane(pane)?.seedContext).toBe(true);
      expect(get(panes.structuredChatHistory)[pane]).toEqual([expect.objectContaining({ text: 'Keep this message' })]);
    } else {
      expect(recordForPane(pane)?.restoredMode).toBe('fresh');
    }
  });

  it('records the active account and journals an approval decision exactly once', async () => {
    fake.set(4, ready({ approvals: [{ requestId: 11, kind: 'command', title: 'Run?', detail: 'ls' }] }));
    panes.markStructuredChatPane(4, 'codex');
    const record = recordForPane(4)!;
    expect(record.accountId).toBe('work');
    await answerStructuredApproval(4, 11, 'decline');
    await tick();
    const events = replayStructuredEvents(record.id, 0).events.filter((e) => e.type.startsWith('approval.'));
    expect(events.map((e) => [e.type, e.payload.decision ?? null])).toEqual([
      ['approval.requested', null],
      ['approval.resolved', 'decline'],
    ]);
  });

  it('persists explicit resume ownership instead of the globally selected account', async () => {
    fake.set(41, ready({ threadId: 'owned-thread' }));
    panes.markStructuredChatPane(41, 'codex');
    bindStructuredAccount(41, 'original', 'original@example.com');
    await tick();
    expect(recordForPane(41)).toMatchObject({ accountId: 'original', accountLabel: 'original@example.com' });
    flushSessionStore();
    expect(env.data.get('spacron_structured_sessions')).toContain('original@example.com');
  });

  it('clears into a new conversation and resumes an earlier record in the same pane', async () => {
    fake.set(5, ready({ items: [{ id: 'u', kind: 'user', text: 'first chat' }], threadId: 'thread-old' }));
    panes.markStructuredChatPane(5, 'codex');
    await tick();
    const first = recordForPane(5)!.id;
    const { recordSubagentSnapshot, subagentSpawnReceipts } = await import('./session-store');
    const { restoreMcpSubagents } = await import('./mcp-subagents');
    recordSubagentSnapshot(first, [{
      id: 'old-child', parentSessionId: 5, agent: 'claude', assignment: 'Review the old chat',
      status: 'completed', startedAt: 123,
    }]);

    expect(await clearStructuredConversation(5)).toBe(true);
    await tick();
    expect(get(structuredSessions)[first].nativeSessionId).toBe('thread-9');
    expect(structuredSessionHistory(first).items).toEqual([]);
    const { forgetChatCommands } = await import('$lib/services/terminal-chat-commands');
    const { clearQueue } = await import('$lib/services/terminal-chat-queue');
    expect(forgetChatCommands).toHaveBeenCalledWith(5);
    expect(clearQueue).toHaveBeenCalledWith(5);
    expect(get(structuredSessions)[first].subagents).toEqual([]);
    expect(subagentSpawnReceipts(get(structuredSessions)[first])).toEqual([]);
    expect(restoreMcpSubagents).toHaveBeenLastCalledWith(5, first, []);

    // Make a second, detached record of the same provider to resume.
    fake.set(6, ready({ items: [{ id: 'v', kind: 'user', text: 'second chat' }], threadId: 'thread-6' }));
    panes.markStructuredChatPane(6, 'codex');
    await tick();
    const second = recordForPane(6)!.id;
    terminal.sessions = [{ id: 6, isRunning: true }];
    panes.forgetStructuredChatPane(6);
    expect(get(structuredSessions)[second].lifecycle).toBe('detached');

    expect(await resumeStructuredSessionInPane(5, second)).toBe(true);
    expect(recordForPane(5)?.id).toBe(second);
    expect(fake.provider.start).toHaveBeenLastCalledWith(5, '/repo', { resumeId: 'thread-6', access: 'ask', accountId: 'work', model: null, effort: null });
    expect((get(panes.structuredChatHistory)[5] as { text: string }[]).map((i) => i.text)).toEqual(['second chat']);
    expect(get(structuredSessions)[first].lifecycle).toBe('detached');
  });

  it('restores a converted CLI pane as chat, or adopts it when it came back as the CLI', async () => {
    terminal.sessions = [{ id: 7, isRunning: true, agentPreset: 'codex' }];
    fake.set(7, ready({ threadId: 'thread-7', items: [{ id: 'w', kind: 'assistant', text: 'converted' }] }));
    panes.markStructuredChatPane(7, 'codex');
    await tick();
    const record = recordForPane(7)!;
    expect(record.origin).toBe('converted');

    // Restart: the pane is gone from memory, the record says it was in chat.
    __resetSessionStoreForTests();
    panes.structuredChatPanes.set({});
    structuredSessions.set({ [record.id]: { ...record, lifecycle: 'ready', view: 'chat' } });
    startSessionStore();
    expect(claimConvertedSession('proj', 'codex', '/repo/')).toMatchObject({ id: record.id });
    expect(claimConvertedSession('proj', 'codex', '/repo')).toBeNull(); // already claimed
    expect(await restoreStructuredInChat(70, get(structuredSessions)[record.id])).toBe(true);
    expect(recordForPane(70)?.id).toBe(record.id);

    // The other path: the CLI was relaunched instead.
    __resetSessionStoreForTests();
    panes.structuredChatPanes.set({});
    structuredSessions.set({ [record.id]: { ...record, lifecycle: 'detached', view: 'terminal' } });
    startSessionStore();
    const claimed = claimConvertedSession('proj', 'codex', '/repo')!;
    adoptConvertedPane(71, claimed.id);
    fake.set(71, ready({ threadId: 'thread-7' }));
    terminal.sessions = [{ id: 71, isRunning: true, agentPreset: 'codex' }];
    panes.markStructuredChatPane(71, 'codex');
    expect(recordForPane(71)?.id).toBe(record.id);
  });

  it('hydrates a mounted view from the journal without duplicating live items', async () => {
    fake.set(8, ready({ items: [{ id: 'a', kind: 'user', text: 'old' }, { id: 'b', kind: 'assistant', text: 'live' }] }));
    panes.markStructuredChatPane(8, 'codex');
    await tick();
    panes.setStructuredChatHistory(8, []);
    fake.set(8, ready({ items: [{ id: 'b', kind: 'assistant', text: 'live' }] }));
    expect(hydrateStructuredHistory(8)).toBe(true);
    expect((get(panes.structuredChatHistory)[8] as { id: string }[]).map((i) => i.id)).toEqual(['a']);
  });

  it.each(['codex', 'claude'] as const)('forks a completed %s reply while a later reply streams', async (agent) => {
    terminal.sessions = [{ id: 9, isRunning: true }];
    fake.set(9, ready({ status: 'working', threadId: 'parent', items: [
      { id: 'u', kind: 'user', text: 'first question' },
      { id: 'a', kind: 'assistant', text: 'first reply' },
      { id: 'next', kind: 'user', text: 'next question' },
      { id: 'partial', kind: 'assistant', text: 'working on it' },
    ] }));
    panes.markStructuredChatPane(9, agent);
    await tick();
    const child = (await forkStructuredSession(9, { through: 'a' }))!;
    expect(recordItemsSnapshot(child.id).map(item => item.id)).toEqual(['u', 'a']);
    expect(fake.states.get(9).status).toBe('working');
    expect(recordItemsSnapshot(recordForPane(9)!.id)).toHaveLength(4);
  });

  it('forks through a selected reply without copying later turns or changing the source', async () => {
    terminal.sessions = [{ id: 9, isRunning: true }];
    fake.set(9, ready({ threadId: 'parent', items: [
      { id: 'u', kind: 'user', text: 'hello' },
      { id: 'a', kind: 'assistant', text: 'first reply' },
      { id: 'later', kind: 'user', text: 'private later turn' },
    ] }));
    panes.markStructuredChatPane(9, 'codex');
    await tick();
    const parent = recordForPane(9)!;
    const child = (await forkStructuredSession(9, { through: 'a' }))!;
    expect(recordItemsSnapshot(child.id).map(item => item.id)).toEqual(['u', 'a']);
    expect(recordItemsSnapshot(parent.id)).toHaveLength(3);
    expect(child.nativeSessionId).toBeNull();
    expect(child.seedContext).toBe(true);
    expect(await forkStructuredSession(9, { through: 'missing' })).toBeNull();
    const other = await forkStructuredSession(9, { target: { agent: 'claude', command: 'claude' } });
    expect(other).toMatchObject({ provider: 'claude', nativeSessionId: null, seedContext: true, accountId: null, model: null });
    expect(recordItemsSnapshot(other!.id)).toHaveLength(3);
  });

  it('cuts the provider\'s own conversation at the selected reply when it can', async () => {
    terminal.sessions = [{ id: 23, isRunning: true }];
    fake.set(23, ready({ threadId: 'thread-23', items: [
      { id: 'u1', kind: 'user', text: 'hello' },
      { id: 'a1', kind: 'assistant', text: 'first reply' },
      { id: 'u2', kind: 'user', text: 'later' },
    ] }));
    panes.markStructuredChatPane(23, 'codex');
    await tick();
    const forkThrough = vi.fn(async (): Promise<string | null> => 'cut-23');
    Object.assign(fake.provider, { forkThrough });
    try {
      expect(await forkStructuredSession(23, { through: 'a1' })).toMatchObject({ nativeSessionId: 'cut-23', seedContext: false, forkMode: 'native' });
      expect(forkThrough).toHaveBeenCalledWith(23, 'a1');
      forkThrough.mockResolvedValueOnce(null);
      expect(await forkStructuredSession(23, { through: 'a1' })).toMatchObject({ nativeSessionId: null, seedContext: true });
      Object.assign(fake.provider, { resumePoint: () => 'reply-uuid' });
      expect(await forkStructuredSession(23, { through: 'a1' })).toMatchObject({
        nativeSessionId: null, forkSourceId: 'thread-23', forkAt: 'reply-uuid', seedContext: false,
      });
    } finally {
      delete (fake.provider as Record<string, unknown>).forkThrough;
      delete (fake.provider as Record<string, unknown>).resumePoint;
    }
  });

  it('forks a session with journal history and links lineage', async () => {
    terminal.sessions = [{ id: 9, isRunning: true }];
    fake.set(9, ready({ threadId: 'thread-9', items: [{ id: 'u1', kind: 'user', text: 'base message' }] }));
    panes.markStructuredChatPane(9, 'codex');
    await tick();
    const current = recordForPane(9)!;
    const forked = await forkStructuredSession(9, { title: 'Branch 1' });
    expect(forked).not.toBeNull();
    expect(forked?.forkedFrom).toBe(current.id);
    expect(forked?.title).toBe('Branch 1');
    expect(get(structuredSessions)[forked!.id]).toBeDefined();
  });

  it('sends a fork its history, or forks the provider session, on first open', async () => {
    terminal.sessions = [{ id: 21, isRunning: true }];
    fake.set(21, ready({ threadId: 'thread-21', items: [{ id: 'u1', kind: 'user', text: 'codeword PELICAN' }] }));
    panes.markStructuredChatPane(21, 'codex');
    await tick();

    // No native fork: the history rides on the first prompt.
    const copy = (await forkStructuredSession(21))!;
    expect(copy.seedContext).toBe(true);
    await resumeStructuredSessionInPane(21, copy.id);
    expect(paneWireText(21, 'which word?').text).toContain('codeword PELICAN');
    clearPaneContext(21);

    // A side chat hides the copied parent transcript behind a compact summary while keeping wire context.
    const sideCopy = (await forkStructuredSession(21, { title: 'Side: Main' }))!;
    const sidePane = await openStructuredRecordBeside(21, sideCopy.id, 'question');
    expect(sidePane).not.toBeNull();
    expect(get(panes.structuredChatHistory)[sidePane!] ?? []).toEqual([]);
    expect(recordForPane(sidePane!)?.sideParent).toMatchObject({
      messageCount: 1,
      topic: 'codeword PELICAN',
      inheritedItemCount: 1,
    });
    expect(paneWireText(sidePane!, 'what is the word?').text).toContain('codeword PELICAN');
    // Re-hydrating after mount still keeps inherited parent messages out of the side chat history.
    hydrateStructuredHistory(sidePane!);
    expect(get(panes.structuredChatHistory)[sidePane!] ?? []).toEqual([]);
    clearPaneContext(sidePane!);

    // A provider that forks at start is given the source id and no transcript.
    terminal.sessions = [{ id: 21, isRunning: true }, { id: 22, isRunning: true }];
    fake.set(22, ready({ threadId: 'thread-22' }));
    panes.markStructuredChatPane(22, 'codex');
    await tick();
    Object.assign(fake.provider, { capabilities: { fork: true }, fork: async () => ({ nativeSessionId: null, forkSourceId: 'source-21' }) });
    try {
      fake.set(22, ready({ items: [{ id: 'u1', kind: 'user', text: 'codeword PELICAN' }] }));
      await tick();
      const native = (await forkStructuredSession(22))!;
      expect(native).toMatchObject({ forkSourceId: 'source-21', seedContext: false });
      fake.provider.start.mockClear();
      await resumeStructuredSessionInPane(22, native.id);
      expect(fake.provider.start).toHaveBeenCalledWith(22, expect.anything(), expect.objectContaining({ resumeId: 'source-21', forkSession: true }));
      expect(paneWireText(22, 'which word?').text).toBe('which word?');
    } finally {
      delete (fake.provider as Record<string, unknown>).capabilities;
      delete (fake.provider as Record<string, unknown>).fork;
    }
  });

  it('rewinds a session by rolling back journal to previous user turn', async () => {
    terminal.sessions = [{ id: 10, isRunning: true }];
    fake.set(10, ready({
      threadId: 'thread-10',
      items: [
        { id: 'u1', kind: 'user', text: 'first user turn' },
        { id: 'a1', kind: 'assistant', text: 'first reply' },
        { id: 'u2', kind: 'user', text: 'second user turn' },
        { id: 'a2', kind: 'assistant', text: 'second reply' },
      ],
    }));
    panes.markStructuredChatPane(10, 'codex');
    await tick();
    const ok = await rewindStructuredSession(10);
    expect(ok).toBe(true);
    expect((get(panes.structuredChatHistory)[10] as { id: string }[]).map((i) => i.id)).toEqual(['u1', 'a1']);
  });

  describe('rewinding to a named message', () => {
    const items = [
      { id: 'u1', kind: 'user', text: 'first', images: ['data:image/png;base64,AA'] },
      { id: 'a1', kind: 'assistant', text: 'first reply' },
      { id: 'u2', kind: 'user', text: 'second' },
      { id: 'a2', kind: 'assistant', text: 'second reply' },
      { id: 'u3', kind: 'user', text: 'third' },
    ];
    const open = async (pane: number, agent: 'codex' | 'claude' = 'codex') => {
      terminal.sessions = [{ id: pane, isRunning: true }];
      fake.set(pane, ready({ threadId: `thread-${pane}`, items }));
      panes.markStructuredChatPane(pane, agent);
      await tick();
      fake.provider.start.mockClear();
      fake.claudeProvider.start.mockClear();
    };
    const history = (pane: number) => get(panes.structuredChatHistory)[pane] as { id: string; text: string; images?: string[] }[];

    it('restarts with the kept messages as context, and keeps their images on screen', async () => {
      await open(31);
      expect(await rewindStructuredSession(31, { turnId: 'u2' })).toBe(true);
      expect(history(31).map((item) => item.id)).toEqual(['u1', 'a1']);
      expect(history(31)[0]).toMatchObject({ text: 'first', images: ['data:image/png;base64,AA'] });
      expect(fake.provider.start).toHaveBeenCalledWith(31, '/repo', expect.objectContaining({ resumeId: null }));
      const wire = paneWireText(31, 'edited').text;
      expect(wire).toContain('first reply');
      expect(wire).not.toContain('second');
      clearPaneContext(31);
    });

    it('sends no context when the first message is the one edited', async () => {
      await open(32);
      expect(await rewindStructuredSession(32, { turnId: 'u1' })).toBe(true);
      expect(history(32)).toEqual([]);
      expect(paneWireText(32, 'edited').text).not.toContain('first');
    });

    it('changes nothing for a message that is not in the chat', async () => {
      await open(33);
      expect(await rewindStructuredSession(33, { turnId: 'gone' })).toBe(false);
      expect(fake.provider.start).not.toHaveBeenCalled();
      expect(fake.states.get(33).items).toHaveLength(5);
    });

    it('uses the native rewind without a restart, on the new thread', async () => {
      const rewind = vi.fn(async (id: number) => { fake.set(id, { items: [], threadId: 'forked' }); return true; });
      Object.assign(fake.provider, { capabilities: { rewind: true }, rewind });
      try {
        await open(34);
        expect(await rewindStructuredSession(34, { turnId: 'u2' })).toBe(true);
        await tick();
        expect(rewind).toHaveBeenCalledWith(34, { turnId: 'u2' });
        expect(fake.provider.start).not.toHaveBeenCalled();
        expect(history(34).map((item) => item.id)).toEqual(['u1', 'a1']);
        expect(recordForPane(34)!.nativeSessionId).toBe('forked');
        expect(replayStructuredEvents(recordForPane(34)!.id, 0).events.some((event) => event.type === 'session.cleared')).toBe(false);
      } finally {
        delete (fake.provider as Record<string, unknown>).capabilities;
        delete (fake.provider as Record<string, unknown>).rewind;
      }
    });

    it('resumes from the last kept reply when the provider can', async () => {
      Object.assign(fake.claudeProvider, { resumePoint: () => 'a1' });
      try {
        await open(35, 'claude');
        expect(await rewindStructuredSession(35, { turnId: 'u2' })).toBe(true);
        expect(fake.claudeProvider.start).toHaveBeenCalledWith(35, '/repo', expect.objectContaining({ resumeId: 'thread-35', forkSession: true, resumeAt: 'a1' }));
        expect(paneWireText(35, 'edited').text).not.toContain('first reply');
      } finally {
        delete (fake.claudeProvider as Record<string, unknown>).resumePoint;
      }
    });

    it('goes back to the whole conversation when the agent will not restart', async () => {
      await open(36);
      fake.provider.start.mockImplementationOnce(async (id: number) => { fake.set(id, ready({ status: 'failed', error: 'no network' })); });
      expect(await rewindStructuredSession(36, { turnId: 'u2' })).toBe(false);
      expect(history(36).map((item) => item.id)).toEqual(['u1', 'a1', 'u2', 'a2', 'u3']);
      expect(fake.provider.start).toHaveBeenLastCalledWith(36, '/repo', expect.objectContaining({ resumeId: 'thread-36' }));
    });
  });

  it('leaves a chat unnamed when automatic chat names are turned off', async () => {
    chatAutoNames.set(false);
    try {
      terminal.sessions = [{ id: 15, isRunning: true }];
      fake.set(15, ready());
      panes.markStructuredChatPane(15, 'codex');
      await tick();
      const record = recordForPane(15)!;

      fake.set(15, ready({ items: [{ id: 'u', kind: 'user', text: 'Fix the flaky test' }] }));
      await tick();
      expect(get(structuredSessions)[record.id].title).not.toBe('Fix the flaky test');
      expect(get(structuredSessions)[record.id].titleAuto).toBe(true);
    } finally {
      chatAutoNames.set(true);
    }
  });

  it.each([
    [-90, 'TITLE: Flaky test repair', 'Flaky test repair'],
    [-91, 'You have hit your usage limit.', 'Please fix the flaky test in CI'],
  ])('titles a standalone chat with its own agent on first send (pane %i)', async (pane, reply, expected) => {
    titles.agent.mockClear();
    titles.agent.mockImplementation(async (command: string) => (command === 'agent_cli_generate_commit_message' ? reply : ''));
    const created = createStandaloneStructuredRecord({ provider: 'codex' });
    fake.set(pane, ready());
    await attachStandaloneRecordToPane(pane, created.id, { startProvider: true });
    await tick();
    expect(get(structuredSessions)[created.id].title).toBeNull();
    expect(get(structuredSessions)[created.id].titleAuto).toBe(true);

    fake.set(pane, ready({ status: 'working', items: [{ id: 'u', kind: 'user', text: 'Please fix the flaky test in CI' }] }));
    await tick();
    expect(titles.agent).toHaveBeenCalledWith('agent_cli_generate_commit_message', expect.objectContaining({ agent: 'codex' }));
    expect(titles.provider).not.toHaveBeenCalled();
    expect(get(structuredSessions)[created.id].title).toBe(expected);
    expect(get(structuredSessions)[created.id].titleAuto).toBe(false);
  });

  it('counts only active intervals across Arena follow-ups', () => {
    const { id } = createProjectListChatRecord({ arena: true, projectId: 'proj-1', cwd: '/project', provider: 'codex' });
    expect(listProjectListChatRecords('proj-1').map(record => record.id)).not.toContain(id);
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(1000);
      updateStandaloneStructuredRecord(id, { lifecycle: 'working' });
      clock.mockReturnValue(3000);
      updateStandaloneStructuredRecord(id, { lifecycle: 'ready' });
      clock.mockReturnValue(9000);
      updateStandaloneStructuredRecord(id, { lifecycle: 'working' });
      clock.mockReturnValue(10000);
      updateStandaloneStructuredRecord(id, { lifecycle: 'failed' });
      expect(get(structuredSessions)[id].arenaMetrics?.elapsed).toBe(3000);
    } finally {
      clock.mockRestore();
    }
  });

  it('titles a project list chat with its own agent on first send', async () => {
    titles.agent.mockClear();
    titles.agent.mockImplementation(async (command: string) => (command === 'agent_cli_generate_commit_message' ? 'TITLE: Greeting check-in' : ''));
    const created = createProjectListChatRecord({ projectId: 'proj-1', cwd: '/project', provider: 'codex' });
    expect(listProjectListChatRecords('proj-1').map(({ id }) => id)).toContain(created.id);
    fake.set(-93, ready());
    await attachStandaloneRecordToPane(-93, created.id, { startProvider: true });
    await tick();
    expect(get(structuredSessions)[created.id].title).toBeNull();

    fake.set(-93, ready({ status: 'working', items: [{ id: 'u', kind: 'user', text: "what's up?" }] }));
    await tick();
    expect(titles.agent).toHaveBeenCalledWith('agent_cli_generate_commit_message', expect.objectContaining({ agent: 'codex', worktreePath: '/project' }));
    expect(titles.provider).not.toHaveBeenCalled();
    expect(get(structuredSessions)[created.id].title).toBe('Greeting check-in');
  });

  it('upgrades a project list chat worktree branch in place once the model title arrives', async () => {
    const worktreeCwd = '/project/.spacron/worktrees/thread-do-it-so-that-the-menu-abc123';
    const initialBranch = 'thread/do-it-so-that-the-menu-abc123';
    titles.agent.mockClear();
    titles.agent.mockImplementation(async (command: string, args?: unknown) => {
      if (command === 'agent_cli_generate_commit_message') return 'TITLE: Hidden bots menu';
      if (command === 'workspace_git_worktree_diff_stat') return { branch: initialBranch };
      if (command === 'workspace_git_rename_worktree') return (args as { newBranch?: string })?.newBranch ?? '';
      return '';
    });
    const created = createProjectListChatRecord({ projectId: 'proj-1', cwd: worktreeCwd, provider: 'codex' });
    fake.set(-95, ready());
    await attachStandaloneRecordToPane(-95, created.id, { startProvider: true });
    await tick();

    fake.set(-95, ready({
      status: 'working',
      items: [{ id: 'u', kind: 'user', text: 'Do it so that the menu bar for the hidden bots moves to the side' }],
    }));
    await tick();
    await tick();
    expect(get(structuredSessions)[created.id].title).toBe('Hidden bots menu');
    expect(titles.agent).toHaveBeenCalledWith('workspace_git_rename_worktree', {
      projectId: 'proj-1',
      worktreePath: worktreeCwd,
      branch: initialBranch,
      newBranch: 'thread/hidden-bots-menu',
      unique: true,
    });
  });

  it('does not reload the journal beside a running standalone agent', async () => {
    const created = createStandaloneStructuredRecord({ provider: 'codex' });
    fake.set(-92, ready());
    await attachStandaloneRecordToPane(-92, created.id, { startProvider: true });
    await tick();
    fake.set(-92, ready({ items: [{ id: 'u', kind: 'user', text: 'once only' }] }));
    await tick();
    await attachStandaloneRecordToPane(-92, created.id, { startProvider: false });
    await attachStandaloneRecordToPane(-92, created.id, { startProvider: true });
    expect(get(panes.structuredChatHistory)[-92] ?? []).toEqual([]);
  });

  it('resumes a History chat with its saved model and account, keeping its transcript if resume fails', async () => {
    const items = [{ id: 'u', kind: 'user' as const, text: 'Original prompt' }];
    const chat = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/project',
      provider: 'codex',
      model: 'saved-model',
      history: { nativeId: 'history-thread', accountId: 'old-profile', title: 'Original title', items },
    });
    fake.provider.start.mockImplementationOnce(async (pane) => {
      fake.set(pane, ready({ status: 'failed', error: 'no rollout found for thread id history-thread' }));
    });
    await expect(attachStandaloneRecordToPane(-94, chat.id, { startProvider: true })).resolves.toBe(false);
    expect(fake.provider.start.mock.calls.filter(([pane]) => pane === -94)).toHaveLength(1);
    expect(fake.provider.start).toHaveBeenCalledWith(-94, '/project', expect.objectContaining({
      resumeId: 'history-thread', model: 'saved-model', accountId: 'old-profile',
    }));
    expect(get(panes.structuredChatHistory)[-94]).toMatchObject(items);
    expect(get(structuredSessions)[chat.id]).toMatchObject({ nativeSessionId: 'history-thread', lifecycle: 'failed' });
  });

  it('names a chat from its first prompt but never renames a CLI conversation switched into chat', async () => {
    terminal.sessions = [{ id: 11, isRunning: true }];
    fake.set(11, ready());
    panes.markStructuredChatPane(11, 'codex');
    await tick();
    const chat = recordForPane(11)!;
    expect(chat.origin).toBe('chat');
    expect(get(structuredSessions)[chat.id].titleAuto).toBe(true);

    fake.set(11, ready({
      items: [
        { id: 'u', kind: 'user', text: buildProjectBriefMessage('Fix the flaky test\nand rerun it') },
        { id: 'a', kind: 'assistant', text: 'Done — tests are green.' },
      ],
    }));
    await tick();
    expect(get(structuredSessions)[chat.id].title).toBe('Fix the flaky test');
    expect(get(structuredSessions)[chat.id].titleAuto).toBe(false);

    // A CLI pane switched into chat keeps the title the terminal gave it.
    terminal.sessions = [{ id: 12, isRunning: true, agentPreset: 'codex', title: 'my cli run' }];
    fake.set(12, ready());
    panes.markStructuredChatPane(12, 'codex');
    await tick();
    const converted = recordForPane(12)!;
    expect(converted.origin).toBe('converted');
    expect(get(structuredSessions)[converted.id].titleAuto).toBe(false);

    fake.set(12, ready({ items: [{ id: 'u2', kind: 'user', text: 'a new prompt that must not become the title' }] }));
    await tick();
    expect(get(structuredSessions)[converted.id].title).toBe('my cli run');
  });

  it('mirrors a goal and keeps an answered card as a receipt', async () => {
    terminal.sessions = [{ id: 14, isRunning: true }];
    fake.set(14, ready({ approvals: [{ requestId: 21, kind: 'other', title: 'Allow this agent action?', detail: 'ls', options: [{ id: 'proceed_once', label: 'Once', kind: 'allow_once' }] }] }));
    panes.markStructuredChatPane(14, 'codex');
    await tick();
    const record = recordForPane(14)!;

    expect(setStructuredGoal(14, 'Ship the fix')).toBe(true);
    expect(get(structuredSessions)[record.id].goal).toMatchObject({ text: 'Ship the fix', state: 'active' });
    expect(clearStructuredGoal(14)).toBe(true);
    expect(get(structuredSessions)[record.id].goal).toBeNull();

    await answerStructuredApproval(14, 21, 'accept', 'proceed_once', 'Once');
    await tick();
    expect(approvalReceipts(record.id)).toEqual([
      expect.objectContaining({ requestId: '21', decision: 'accept', optionId: 'proceed_once', optionLabel: 'Once', title: 'Allow this agent action?' }),
    ]);
  });

  it('anchors a receipt to the row it was answered after', async () => {
    terminal.sessions = [{ id: 15, isRunning: true }];
    const asked = { id: 'q', kind: 'assistant' as const, text: 'Which one?' };
    const approvals = [{ requestId: 22, kind: 'other' as const, title: 'Pick one', detail: '', options: [] }];
    fake.set(15, ready({ items: [asked], approvals }));
    panes.markStructuredChatPane(15, 'codex');
    await tick();
    const record = recordForPane(15)!;

    await answerStructuredApproval(15, 22, 'accept', undefined, 'Blue');
    fake.set(15, ready({ items: [asked, { id: 'later', kind: 'assistant', text: 'Blue it is.' }] }));
    await tick();
    expect(approvalReceipts(record.id)).toEqual([expect.objectContaining({ afterItemId: 'q' })]);
    expect(await clearStructuredConversation(15)).toBe(true);
    await tick();
    expect(approvalReceipts(record.id)).toEqual([]);
  });

  it('archives a chat out of the tabs and restore, and keeps it for /unarchive', async () => {
    terminal.sessions = [{ id: 13, isRunning: true }];
    fake.set(13, ready({ items: [{ id: 'u', kind: 'user', text: 'archive me' }] }));
    panes.markStructuredChatPane(13, 'codex');
    await tick();
    const record = recordForPane(13)!;

    expect(archiveStructuredSession(13)).toBe(true);
    expect(get(structuredSessions)[record.id]).toMatchObject({ archived: true });
    expect(get(structuredSessions)[record.id].archivedAt).toBeTypeOf('number');
    expect(listStructuredSessions({ projectId: 'proj' }).map((r) => r.id)).not.toContain(record.id);
    expect(listArchivedSessions({ projectId: 'proj' }).map((r) => r.id)).toContain(record.id);

    expect(archiveStructuredRecord(record.id, false)).toBe(true);
    expect(get(structuredSessions)[record.id].archived).toBe(false);
    expect(listStructuredSessions({ projectId: 'proj' }).map((r) => r.id)).toContain(record.id);
    expect(listArchivedSessions({ projectId: 'proj' })).toHaveLength(0);
  });

  it('switches agents mid-conversation while preserving record ID, adding divider, and seeding history', async () => {
    terminal.sessions = [{ id: 15, isRunning: true }];
    const seededItems = [
      { id: 'u1', kind: 'user', text: 'Plan the feature' },
      { id: 'a1', kind: 'assistant', text: 'Here is a 3-step plan.' },
    ];
    fake.set(15, ready({ items: seededItems }));
    panes.markStructuredChatPane(15, 'codex', 'codex', 'chat');
    await tick();
    const record = recordForPane(15)!;

    // Refuses to switch while a turn is working
    fake.set(15, ready({ status: 'working', items: seededItems }));
    expect(await switchStructuredAgent(15, 'claude')).toBe(false);

    fake.set(15, ready({ items: seededItems }));
    expect(await switchStructuredAgent(15, 'claude', { model: 'sonnet', effort: 'high' })).toBe(true);

    expect(fake.provider.close).toHaveBeenCalledWith(15);
    expect(fake.claudeProvider.start).toHaveBeenCalled();
    const updated = recordForPane(15)!;
    expect(updated.id).toBe(record.id);
    expect(updated.provider).toBe('claude');
    expect(updated.nativeSessionId).toBeNull();
    expect(updated.seedContext).toBe(true);
    const items = recordItemsSnapshot(record.id);
    expect(items).toContainEqual(expect.objectContaining({
      kind: 'notice',
      text: 'Switched from codex to Claude Code',
      agentSwitch: {
        from: { command: 'codex', name: 'codex' },
        to: { command: 'claude', name: 'Claude Code' },
        model: 'sonnet',
        effort: 'high',
        carriesContext: true,
      },
    }));
    expect(paneWireText(15, 'Continue from step 2').text).toContain('Plan the feature');
  });

  it('records the handoff when the previous agent was stopped before replying', async () => {
    terminal.sessions = [{ id: 17, isRunning: true }];
    fake.set(17, ready({ items: [{ id: 'u1', kind: 'user', text: 'Plan it' }], stoppedTurn: { reason: 'error' } }));
    panes.markStructuredChatPane(17, 'codex', 'codex', 'chat');
    await tick();
    const record = recordForPane(17)!;
    expect(await switchStructuredAgent(17, 'claude')).toBe(true);
    expect(recordItemsSnapshot(record.id).find((item) => item.agentSwitch)?.agentSwitch)
      .toMatchObject({ interrupted: true, carriesContext: true });
    expect(paneWireText(17, 'Go on').text).toContain('Plan it');
  });

  it.each([
    ['codex', 'claude'],
    ['opencode', 'claude'],
    ['opencode', 'codex'],
  ] as const)('hands a brief from %s to %s once after a switch', async (source, target) => {
    terminal.sessions = [{ id: 16, isRunning: true }];
    const seededItems = [
      { id: 'u1', kind: 'user', text: 'Add a login page' },
      { id: 't1', kind: 'tool', toolName: 'Edit', toolStatus: 'done', text: 'Edited login.tsx', toolData: { file_path: 'src/login.tsx' } },
      { id: 't2', kind: 'tool', toolName: 'Bash', toolStatus: 'done', text: 'npm test', toolData: { command: 'npm test' } },
      { id: 'a1', kind: 'assistant', text: 'The login page is in.' },
    ];
    fake.set(16, ready({ items: seededItems }));
    panes.markStructuredChatPane(16, source, source, 'chat');
    await tick();
    const record = recordForPane(16)!;
    expect(await switchStructuredAgent(16, target)).toBe(true);
    expect(recordForPane(16)!.handoverFrom).toMatchObject({ agent: source, interrupted: false });

    const first = paneWireText(16, 'Now add a logout button');
    expect(first.text).toContain(`You are taking over this chat from ${source}`);
    expect(first.text).toContain('The login page is in.');
    expect(first.text).toContain('- src/login.tsx');
    expect(first.text).toContain('- npm test');
    expect(first.text).toContain('Add a login page');
    expect(first.text).toContain('Now add a logout button');
    first.sent();

    // Once only: the new agent has its own session from here.
    expect(paneWireText(16, 'And a test').text).not.toContain('taking over');
    expect(get(structuredSessions)[record.id]).toMatchObject({ seedContext: false, handoverFrom: null });
  });

  it('keeps a chat run by the pill out of the list until it is opened', () => {
    const task = createStandaloneStructuredRecord({ provider: 'codex', fromPill: true });
    expect(listStandaloneStructuredRecords().map((r) => r.id)).not.toContain(task.id);
    revealPillChat(task.id);
    expect(listStandaloneStructuredRecords().map((r) => r.id)).toContain(task.id);
  });

  it('manages standalone records and migrates legacy standalone threads once idempotently', async () => {
    env.data.clear();
    const created = createStandaloneStructuredRecord({ provider: 'codex', title: 'Draft idea' });
    expect(listStandaloneStructuredRecords().map((r) => r.id)).toContain(created.id);
    expect(updateStandaloneStructuredRecord(created.id, { pinned: true, model: 'gpt-5' })).toBe(true);
    expect(listStandaloneStructuredRecords()[0]).toMatchObject({ id: created.id, pinned: true, model: 'gpt-5' });

    expect(archiveStructuredRecord(created.id, true)).toBe(true);
    expect(listStandaloneStructuredRecords().map(r => r.id)).not.toContain(created.id);
    expect(archiveStructuredRecord(created.id, false)).toBe(true);
    expect(listStandaloneStructuredRecords().map(r => r.id)).toContain(created.id);

    expect(updateStandaloneStructuredRecord(created.id, { hidden: true })).toBe(true);
    expect(listStandaloneStructuredRecords().map((r) => r.id)).not.toContain(created.id);
    expect(listStandaloneStructuredRecords(undefined, { includeHidden: true })).toContainEqual(
      expect.objectContaining({ id: created.id, hidden: true }),
    );
    flushSessionStore();
    const persisted = JSON.parse(env.data.get('spacron_structured_sessions') ?? '{}') as Record<string, { hidden?: boolean }>;
    expect(persisted[created.id]?.hidden).toBe(true);
    expect(updateStandaloneStructuredRecord(created.id, { hidden: false })).toBe(true);
    expect(listStandaloneStructuredRecords().map((r) => r.id)).toContain(created.id);

    const migratedCount = migrateLegacyStandaloneRecords(
      [{ id: 'legacy-1', title: 'Old standalone chat', pinned: false, standaloneWorkspaceId: 'ws-1', createdAt: 10, lastActivityAt: 20 }],
      { 'legacy-1': [{ id: 'm1', role: 'user', text: 'Hello', ts: 10 }, { id: 'm2', role: 'assistant', text: 'Hi!', ts: 11 }] },
      'claude',
    );
    expect(migratedCount).toBe(1);
    expect(migrateLegacyStandaloneRecords([], {}, 'claude')).toBe(0);
    const items = recordItemsSnapshot('ss_legacy_legacy-1');
    expect(items.map((i) => i.text)).toEqual(['Hello', 'Hi!']);

    await deleteStandaloneStructuredRecord(created.id);
    expect(listStandaloneStructuredRecords().map((r) => r.id)).not.toContain(created.id);
  });

  it('resumes a stopped turn directly when ready and reconnects first when failed', async () => {
    const pane = 61;
    fake.set(pane, ready({ status: 'ready', threadId: 'thread-61', stoppedTurn: { reason: 'interrupted', detail: null, at: 1 } }));
    panes.markStructuredChatPane(pane, 'codex');
    await tick();
    fake.provider.start.mockClear();
    fake.provider.resumeTurn.mockClear();

    expect(await resumeStoppedTurn(pane)).toBe(true);
    expect(fake.provider.start).not.toHaveBeenCalled();
    expect(fake.provider.resumeTurn).toHaveBeenCalledWith(pane);

    fake.set(pane, ready({ status: 'failed', error: 'Codex stopped.', threadId: 'thread-61', stoppedTurn: { reason: 'error', detail: 'Codex stopped.', at: 2 } }));
    fake.provider.start.mockClear();
    fake.provider.resumeTurn.mockClear();

    expect(await resumeStoppedTurn(pane)).toBe(true);
    expect(fake.provider.start).toHaveBeenCalledWith(pane, '/repo', expect.objectContaining({ resumeId: 'thread-61' }));
    expect(fake.provider.resumeTurn).toHaveBeenCalledWith(pane);
  });

  it('persists visualsKey across restart, copies on fork, rotates on clear, and deletes on remove/prune', async () => {
    const created = createStandaloneStructuredRecord({ provider: 'claude', cwd: '/repo', title: 'Charts' });
    const initialKey = created.visualsKey;
    expect(initialKey).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    flushSessionStore();

    const persisted = JSON.parse(env.data.get('spacron_structured_sessions') ?? '{}') as Record<string, { visualsKey?: string }>;
    expect(persisted[created.id]?.visualsKey).toBe(initialKey);

    // Hydrating after restart prepares the saved visuals folder key.
    titles.agent.mockClear();
    await attachStandaloneRecordToPane(-1001, created.id, { startProvider: false });
    expect(titles.agent).toHaveBeenCalledWith('chat_visuals_prepare', { key: initialKey });

    // Forking assigns a new independent visualsKey and copies the parent's pages.
    titles.agent.mockClear();
    await attachStandaloneRecordToPane(-1001, created.id, { startProvider: true });
    const forked = await forkStructuredSession(-1001, { title: 'Charts fork' });
    expect(forked?.visualsKey).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    expect(forked?.visualsKey).not.toBe(initialKey);
    expect(titles.agent).toHaveBeenCalledWith('chat_visuals_copy', { fromKey: initialKey, toKey: forked?.visualsKey });

    // Clearing rotates the key and removes the previous folder.
    titles.agent.mockClear();
    expect(await clearStructuredConversation(-1001)).toBe(true);
    const afterClear = get(structuredSessions)[created.id];
    expect(afterClear.visualsKey).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    expect(afterClear.visualsKey).not.toBe(initialKey);
    expect(titles.agent).toHaveBeenCalledWith('chat_visuals_delete', { key: initialKey });

    // Deleting a chat deletes its visuals folder.
    titles.agent.mockClear();
    await deleteStandaloneStructuredRecord(created.id);
    expect(titles.agent).toHaveBeenCalledWith('chat_visuals_delete', { key: afterClear.visualsKey });

    // Pruning an expired chat also deletes its visuals folder.
    titles.agent.mockClear();
    const old = createStandaloneStructuredRecord({ provider: 'claude', cwd: '/repo', createdAt: 1, updatedAt: 1 });
    expect(pruneStructuredSessions(100, true)).toBe(1);
    expect(titles.agent).toHaveBeenCalledWith('chat_visuals_delete', { key: old.visualsKey });
  });
});

describe('missing native session errors', () => {
  it('recognizes missing conversation errors across providers', async () => {
    const { isMissingNativeSession } = await import('./session-store');
    for (const error of [
      'no rollout found for thread id abc',
      'Claude stopped: No conversation found with session ID: abc',
      "Pi stopped: No session found matching '01a25745-82ed-72ce-b0d0-34702dc6e568'",
      'Could not resume Cursor session abc: Session not found',
      'Session file does not exist',
      'Unknown session id abc',
      'Unable to find conversation abc',
    ]) expect(isMissingNativeSession(error), error).toBe(true);
    for (const error of [
      'Authentication required',
      'Session not found: permission denied',
      'Could not resume session abc: connection refused',
      'Session load timed out',
      'Model not found',
      'Executable not found',
    ]) expect(isMissingNativeSession(error), error).toBe(false);
  });
});

describe('keeping chats when many threads are opened', () => {
  beforeEach(() => { __resetSessionStoreForTests(); });

  it('drops old unused threads and never a real chat to make room for them', () => {
    const make = () => createProjectListChatRecord({ projectId: 'p', cwd: 'C:/p', provider: 'claude' });
    const real = Array.from({ length: 50 }, make);
    structuredSessions.update((all) => Object.fromEntries(Object.entries(all).map(([id, record]) =>
      [id, { ...record, title: 'Real', titleAuto: false, updatedAt: 1 }])));
    const blank = Array.from({ length: 30 }, make);
    flushSessionStore();
    const kept = get(structuredSessions);
    expect(real.every((record) => kept[record.id])).toBe(true);
    expect(blank.filter((record) => kept[record.id])).toHaveLength(20);
  });
});

describe('subagent records never restore as legacy stage rooms', () => {
  beforeEach(() => {
    __resetSessionStoreForTests();
    panes.structuredChatPanes.set({});
    fake.states.clear();
  });

  it('marks panes registered via markSubagentRecord as side/subagent and skips them in openChatRecords', async () => {
    startSessionStore();
    markSubagentRecord(71);
    fake.set(71, { status: 'ready', error: null, items: [], models: [], model: null, effort: null, access: 'ask', threadId: 'child-71', approvals: [], contextUsed: null, contextWindow: null });
    panes.markStructuredChatPane(71, 'codex');
    await tick();

    const childRecord = recordForPane(71);
    expect(childRecord?.subagent).toBe(true);
    expect(childRecord?.side).toBe(true);
    expect(openChatRecords('proj')).toEqual([]);
  });

  it('excludes legacy persisted subagent records matched by a parent record subagents list', () => {
    startSessionStore();
    const now = 1_700_000_000_000;
    structuredSessions.set({
      parent: {
        id: 'parent',
        provider: 'codex',
        nativeSessionId: 'p-1',
        preset: 'codex',
        accountId: 'work',
        cwd: '/repo',
        projectId: 'proj',
        listChat: true,
        origin: 'chat',
        view: 'chat',
        lifecycle: 'ready',
        model: null,
        effort: null,
        access: null,
        turnId: null,
        lastSeq: 0,
        title: 'Main thread',
        handoffFrom: null,
        handoffTo: [],
        subagents: [{
          id: 'sub-1',
          parentSessionId: -1001,
          agent: 'codex',
          name: 'Neo',
          assignment: 'Overview research',
          status: 'completed',
          startedAt: now,
        }],
        createdAt: now - 5_000,
        updatedAt: now,
      },
      legacyChild: {
        id: 'legacyChild',
        provider: 'codex',
        nativeSessionId: 'c-1',
        preset: 'codex',
        accountId: 'work',
        cwd: '/repo',
        projectId: 'proj',
        origin: 'chat',
        view: 'chat',
        lifecycle: 'ready',
        model: null,
        effort: null,
        access: null,
        turnId: null,
        lastSeq: 0,
        title: 'Neo',
        handoffFrom: null,
        handoffTo: [],
        createdAt: now + 500,
        updatedAt: now + 10_000,
      },
    });

    expect(openChatRecords('proj')).toEqual([]);
  });
});
