import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  kill: vi.fn(),
  invoke: vi.fn(async (..._args: unknown[]) => ''),
  readTranscript: vi.fn(),
  getBoundTranscript: vi.fn((..._args: unknown[]) => null as string | null),
  readAgentScreen: vi.fn((..._args: unknown[]) => null as string | null),
  exitListeners: [] as Array<(info: { sessionId: number }) => void>,
  ensureStarted: vi.fn((..._args: unknown[]) => Promise.resolve(-1)),
  hydrate: vi.fn((..._args: unknown[]) => Promise.resolve(-1)),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));

vi.mock('$lib/services/terminal-chat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/services/terminal-chat')>();
  return {
    ...actual,
    readTerminalTranscript: (...args: unknown[]) => mocks.readTranscript(...args),
    getBoundTranscript: (...args: unknown[]) => mocks.getBoundTranscript(...args),
  };
});

vi.mock('$lib/services/terminal-screen', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/services/terminal-screen')>();
  return {
    ...actual,
    readAgentScreen: (...args: unknown[]) => mocks.readAgentScreen(...args),
  };
});

vi.mock('$lib/services/standalone-chat', () => ({
  openStandaloneWorkspace: vi.fn(async (id: string) => ({ id, root_path: `/tmp/${id}` })),
  projectFromChat: { set: vi.fn(), subscribe: (fn: (v: null) => void) => { fn(null); return () => {}; } },
}));

vi.mock('$lib/stores/workspace', () => ({
  createProjectFolder: vi.fn(),
  newFolderPromptOpen: { set: vi.fn(), subscribe: (fn: (v: boolean) => void) => { fn(false); return () => {}; } },
}));

vi.mock('$lib/stores/chatNavigation', () => ({
  selectedStandaloneChatId: { set: vi.fn(), subscribe: (fn: (v: null) => void) => { fn(null); return () => {}; } },
  showProjectChat: vi.fn(),
  showProjectListChat: vi.fn(),
}));

vi.mock('$lib/stores/terminal', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    sessions: writable([]),
    allProjectSessions: writable([]),
    activeSessionId: writable(null),
    createTerminalSession: vi.fn(),
    getActiveTerminalProjectId: () => null,
    getSessionRoot: () => null,
    updateSessionTitle: vi.fn(),
    getAgentDisplayName: (cmd: string | null | undefined) => {
      if (cmd === 'aider') return 'Aider';
      if (cmd === 'cline') return 'Cline';
      if (cmd === 'claude') return 'Claude Code';
      return cmd ?? null;
    },
    getSessionAgentStartedAt: () => 0,
    spawnAgentPreset: (...args: unknown[]) => mocks.spawn(...args),
    killSession: (...args: unknown[]) => mocks.kill(...args),
    onSessionExit: (listener: (info: { sessionId: number }) => void) => {
      mocks.exitListeners.push(listener);
      return () => {};
    },
  };
});

vi.mock('$lib/services/structured-chat/standalone-structured', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/services/structured-chat/standalone-structured')>();
  return {
    ...actual,
    ensureStandaloneWorkspaceCwd: vi.fn(async () => '/tmp/standalone'),
    ensureStandaloneRecordStarted: (...args: unknown[]) => mocks.ensureStarted(...args),
    hydrateStandaloneVirtualPane: (...args: unknown[]) => mocks.hydrate(...args),
  };
});

import { getTerminalAgentEntries } from './agent-catalog';
import { buildProjectBriefMessage } from '$lib/services/orchestrator/agent-charter';
import { agentTurnStates, noteAgentPrompted, noteAgentTurnEnded } from '$lib/stores/agentTurnState';
import {
  __resetSessionStoreForTests,
  autoNameStructuredRecord,
  createProjectListChatRecord,
  deleteStandaloneStructuredRecord,
  recordItemsSnapshot,
  structuredSessions,
  syncTerminalTranscriptIntoRecord,
  updateStandaloneStructuredRecord,
} from './session-store';
import { emptyOrNewProjectListChat } from './standalone-structured';
import { threadPrompt } from './thread-links';
import {
  __resetTerminalThreadsForTests,
  canSwitchTerminalThreadToChat,
  findTerminalThreadRecordId,
  formatThreadDropForTerminal,
  getTerminalThreadSessionId,
  launchTerminalThread,
  readTerminalThreadMessages,
  resolveReferencedTerminalThreads,
  stripBootstrapBriefFromScreen,
  stripBootstrapBriefMessages,
  switchTerminalThreadToChat,
  switchThreadToTerminal,
  terminalThreadSessions,
} from './terminal-threads';

const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  __resetTerminalThreadsForTests();
  __resetSessionStoreForTests();
  structuredSessions.set({});
  agentTurnStates.set({});
  mocks.spawn.mockReset();
  mocks.kill.mockReset();
  mocks.kill.mockResolvedValue(undefined);
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue('');
  mocks.readTranscript.mockReset();
  mocks.readTranscript.mockResolvedValue(null);
  mocks.getBoundTranscript.mockReset();
  mocks.getBoundTranscript.mockReturnValue(null);
  mocks.readAgentScreen.mockReset();
  mocks.readAgentScreen.mockReturnValue(null);
  mocks.ensureStarted.mockClear();
  mocks.hydrate.mockClear();
});

describe('terminal threads', () => {
  it('excludes structured chat agents and DeepSeek Harness from terminal-only catalog', () => {
    const entries = getTerminalAgentEntries({ detected: false, favourites: [] });
    const commands = new Set(entries.map((e) => e.command));
    expect(commands.has('aider')).toBe(true);
    expect(commands.has('cline')).toBe(true);
    expect(commands.has('claude')).toBe(false);
    expect(commands.has('codex')).toBe(false);
    expect(commands.has('dsh')).toBe(false);
  });

  it('launches a terminal-only agent without overwriting auto-title and names it on first prompt', async () => {
    mocks.spawn.mockResolvedValueOnce(42);
    const record = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });

    const ptyId = await launchTerminalThread(record.id, { command: 'aider' });
    expect(ptyId).toBe(42);
    expect(getTerminalThreadSessionId(record.id)).toBe(42);
    expect(mocks.spawn).toHaveBeenCalledWith(
      'aider',
      '/repo',
      expect.objectContaining({
        activate: false,
        projectId: 'proj-1',
        threadHosted: true,
        visualsKey: record.visualsKey,
      }),
    );

    const updated = get(structuredSessions)[record.id];
    expect(updated.view).toBe('terminal');
    expect(updated.preset).toBe('aider');
    // Untouched terminal threads stay auto-titled ("New thread") until a prompt is sent.
    expect(updated.title).toBeNull();
    expect(updated.titleAuto).toBe(true);
    expect(canSwitchTerminalThreadToChat(updated)).toBe(false);

    // Sending a prompt keeps the thread as "New thread" until a response lands.
    noteAgentPrompted(42, 'Fix the sidebar alignment');
    expect(get(structuredSessions)[record.id].title).toBeNull();
    expect(get(structuredSessions)[record.id].titleAuto).toBe(true);

    // Once the agent responds, it generates and sets the thread title.
    mocks.invoke.mockResolvedValueOnce('TITLE: Sidebar alignment fix');
    noteAgentTurnEnded(42, 'finished', 'declared');
    await flushAsync();
    expect(get(structuredSessions)[record.id].title).toBe('Sidebar alignment fix');
    expect(get(structuredSessions)[record.id].titleAuto).toBe(false);

    // Clicking New thread must create a fresh chat rather than reusing the terminal thread.
    const fresh = emptyOrNewProjectListChat('proj-1', '/repo');
    expect(fresh.id).not.toBe(record.id);

    // Exiting the PTY detaches the thread cleanly so it can be relaunched.
    for (const listener of mocks.exitListeners) listener({ sessionId: 42 });
    expect(get(terminalThreadSessions)[record.id]).toBeUndefined();
    expect(get(structuredSessions)[record.id].lifecycle).toBe('detached');
  });

  it('switches a chat-capable thread to terminal and back to chat, syncing transcript without duplicates', async () => {
    mocks.spawn.mockResolvedValueOnce(77);
    const record = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    updateStandaloneStructuredRecord(record.id, {
      nativeSessionId: 'sess-abc-123',
      title: 'Fix auth bug',
      titleAuto: false,
    });
    syncTerminalTranscriptIntoRecord(record.id, [
      { id: 'c1', kind: 'user', text: 'Fix auth bug' },
      { id: 'c2', kind: 'assistant', text: 'Looking at auth.ts now.' },
    ]);

    const ptyId = await switchThreadToTerminal(record.id);
    expect(ptyId).toBe(77);
    expect(mocks.spawn).toHaveBeenCalledWith(
      'claude',
      '/repo',
      expect.objectContaining({
        runtimeArgs: expect.stringContaining('--resume sess-abc-123'),
        skipAutoBrief: true,
      }),
    );
    expect(get(structuredSessions)[record.id].view).toBe('terminal');
    expect(get(structuredSessions)[record.id].title).toBe('Fix auth bug');
    expect(canSwitchTerminalThreadToChat(get(structuredSessions)[record.id])).toBe(true);

    mocks.readTranscript.mockResolvedValueOnce({
      sessionId: 'sess-abc-123',
      revision: 'rev-2',
      unchanged: false,
      messages: [
        { id: 't1', kind: 'user', text: 'Fix auth bug' },
        { id: 't2', kind: 'assistant', text: 'Looking at auth.ts now.' },
        { id: 't3', kind: 'user', text: 'Also add a unit test' },
        { id: 't4', kind: 'assistant', text: 'Added auth.test.ts.' },
      ],
      busy: false,
      truncated: false,
      model: 'claude-sonnet-4-6',
      effort: 'high',
      contextUsed: null,
      contextWindow: null,
      permission: null,
    });

    const switchedBack = await switchTerminalThreadToChat(record.id);
    expect(switchedBack).toBe(true);
    expect(mocks.kill).toHaveBeenCalledWith(77);
    const after = get(structuredSessions)[record.id];
    expect(after.view).toBe('chat');
    expect(after.nativeSessionId).toBe('sess-abc-123');
    expect(after.model).toBe('claude-sonnet-4-6');
    expect(after.effort).toBe('high');
    expect(getTerminalThreadSessionId(record.id)).toBeNull();
    expect(mocks.ensureStarted).toHaveBeenCalledWith(record.id);

    // Journal carries the original chat turns plus ONLY the new terminal turns.
    const synced = recordItemsSnapshot(record.id);
    expect(synced.map((m) => `${m.kind}:${m.text}`)).toEqual([
      'user:Fix auth bug',
      'assistant:Looking at auth.ts now.',
      'user:Also add a unit test',
      'assistant:Added auth.test.ts.',
    ]);
  });

  it('strips bootstrap brief turns and unlocks auto-naming when switching an untouched terminal thread to chat', async () => {
    mocks.spawn.mockResolvedValueOnce(88);
    const record = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    // Simulate a legacy thread that was previously stamped with the agent's display name.
    updateStandaloneStructuredRecord(record.id, {
      preset: 'claude',
      title: 'Claude Code',
      titleAuto: false,
    });
    await launchTerminalThread(record.id, { command: 'claude' });

    mocks.readTranscript.mockResolvedValueOnce({
      sessionId: 'sess-brief-only',
      revision: 'rev-1',
      unchanged: false,
      messages: [
        { id: 'b1', kind: 'user', text: buildProjectBriefMessage('') },
        { id: 'b2', kind: 'assistant', text: "Ready. What's the task?" },
      ],
      busy: false,
      truncated: false,
      model: null,
      effort: null,
      contextUsed: null,
      contextWindow: null,
      permission: null,
    });

    await switchTerminalThreadToChat(record.id);
    const after = get(structuredSessions)[record.id];
    expect(after.view).toBe('chat');
    expect(after.title).toBeNull();
    expect(after.titleAuto).toBe(true);
    expect(after.nativeSessionId).toBeNull();
    expect(recordItemsSnapshot(record.id)).toEqual([]);

    // Once the first message gets a response, auto-naming generates and sets the title.
    mocks.invoke.mockResolvedValueOnce('TITLE: Billing checkout refactor');
    expect(autoNameStructuredRecord(record.id, 'Refactor billing checkout', null, 'Refactored checkout flow.')).toBe(true);
    await flushAsync();
    expect(get(structuredSessions)[record.id].title).toBe('Billing checkout refactor');
  });

  it('keeps real messages after stripping the leading bootstrap brief turn', () => {
    const items = stripBootstrapBriefMessages([
      { id: '1', kind: 'user', text: buildProjectBriefMessage('') },
      { id: '2', kind: 'tool', text: 'Read 1 file' },
      { id: '3', kind: 'assistant', text: "Ready. What's the task?" },
      { id: '4', kind: 'user', text: 'Explain the router' },
      { id: '5', kind: 'assistant', text: 'The router lives in src/routes.' },
    ]);
    expect(items.map((item) => item.id)).toEqual(['4', '5']);
  });

  it('kills the live PTY when a terminal thread is deleted', async () => {
    mocks.spawn.mockResolvedValueOnce(99);
    const record = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    await launchTerminalThread(record.id, { command: 'cline' });
    expect(getTerminalThreadSessionId(record.id)).toBe(99);

    await deleteStandaloneStructuredRecord(record.id);
    expect(mocks.kill).toHaveBeenCalledWith(99);
    expect(get(structuredSessions)[record.id]).toBeUndefined();
  });

  it('strips Spacron startup brief and setup ack from a terminal screen without losing real output', () => {
    const untouched = [
      'Claude Code v2.1.358',
      `> ${buildProjectBriefMessage('')}`,
      'Read 1 file',
      "• Ready. What's the task?",
      '✻ Baked for 7s · done 10:20 AM',
    ].join('\n');
    expect(stripBootstrapBriefFromScreen(untouched)).toBe('');

    const withWork = [
      untouched,
      '> Inspect auth.ts for token leaks',
      'Found an unredacted bearer header on line 42.',
    ].join('\n');
    expect(stripBootstrapBriefFromScreen(withWork)).toBe(
      '> Inspect auth.ts for token leaks\nFound an unredacted bearer header on line 42.',
    );

    const noBrief = 'Aider v0.82.0\nApplied edit to src/app.ts';
    expect(stripBootstrapBriefFromScreen(noBrief)).toBe(noBrief);
  });

  it('pulls a live transcript-capable terminal thread into threadPrompt without switching to chat', async () => {
    mocks.spawn.mockResolvedValueOnce(101);
    const record = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    await launchTerminalThread(record.id, { command: 'claude' });
    noteAgentPrompted(101, 'Check database migrations');

    mocks.readTranscript.mockResolvedValueOnce({
      sessionId: 'sess-live-101',
      revision: 'rev-2',
      unchanged: false,
      messages: [
        { id: 'b1', kind: 'user', text: buildProjectBriefMessage('') },
        { id: 'b2', kind: 'assistant', text: "Ready. What's the task?" },
        { id: 'u1', kind: 'user', text: 'Check database migrations' },
        { id: 'a1', kind: 'assistant', text: 'Migration 004 is missing a rollback index.' },
      ],
      busy: false,
      truncated: false,
      model: null,
      effort: null,
      contextUsed: null,
      contextWindow: null,
      permission: null,
    });

    const latestRecord = get(structuredSessions)[record.id];
    const resolved = await resolveReferencedTerminalThreads([record.id], [latestRecord]);
    const prompt = threadPrompt(
      `Summarize spacron-thread://${record.id}`,
      [latestRecord],
      (id) => resolved.get(id) ?? recordItemsSnapshot(id),
    );

    expect(prompt).toContain('Check database migrations');
    expect(prompt).toContain('Migration 004 is missing a rollback index.');
    expect(prompt).not.toContain('Wait for your task.');
    // Thread remains in terminal mode with its PTY untouched.
    expect(get(structuredSessions)[record.id].view).toBe('terminal');
    expect(getTerminalThreadSessionId(record.id)).toBe(101);
    expect(get(structuredSessions)[record.id].nativeSessionId).toBe('sess-live-101');
  });

  it('appends live screen output when a terminal turn has not flushed to transcript yet', async () => {
    mocks.spawn.mockResolvedValueOnce(102);
    const record = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    await launchTerminalThread(record.id, { command: 'claude' });
    noteAgentPrompted(102, 'Run vitest on auth');

    mocks.readTranscript.mockResolvedValueOnce({
      sessionId: 'sess-live-102',
      revision: 'rev-1',
      unchanged: false,
      messages: [
        { id: 'u1', kind: 'user', text: 'Run vitest on auth' },
      ],
      busy: true,
      truncated: false,
      model: null,
      effort: null,
      contextUsed: null,
      contextWindow: null,
      permission: null,
    });
    mocks.readAgentScreen.mockReturnValueOnce('FAIL src/auth.test.ts: expected 200 to be 401');

    const items = await readTerminalThreadMessages(record.id);
    expect(items.some((item) => item.kind === 'user' && item.text === 'Run vitest on auth')).toBe(true);
    expect(items.some((item) => item.kind === 'assistant' && item.text.includes('FAIL src/auth.test.ts'))).toBe(true);
  });

  it('falls back to the cleaned live terminal screen for terminal-only agents like Aider', async () => {
    mocks.spawn.mockResolvedValueOnce(103);
    const record = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    await launchTerminalThread(record.id, { command: 'aider' });
    mocks.readAgentScreen.mockReturnValueOnce('> Refactor parser.ts\nApplied 2 edits to src/parser.ts');

    const latestRecord = get(structuredSessions)[record.id];
    const resolved = await resolveReferencedTerminalThreads([record.id], [latestRecord]);
    const prompt = threadPrompt(
      `Review spacron-thread://${record.id}`,
      [latestRecord],
      (id) => resolved.get(id) ?? recordItemsSnapshot(id),
    );

    expect(prompt).toContain('Applied 2 edits to src/parser.ts');
    expect(mocks.readTranscript).not.toHaveBeenCalled();
  });

  it('does not leak bootstrap brief when dragging an untouched fresh terminal thread', async () => {
    mocks.spawn.mockResolvedValueOnce(104);
    const record = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    await launchTerminalThread(record.id, { command: 'claude' });
    mocks.readTranscript.mockResolvedValueOnce({
      sessionId: 'sess-untouched',
      revision: 'rev-1',
      unchanged: false,
      messages: [
        { id: 'b1', kind: 'user', text: buildProjectBriefMessage('') },
        { id: 'b2', kind: 'assistant', text: "Ready. What's the task?" },
      ],
      busy: false,
      truncated: false,
      model: null,
      effort: null,
      contextUsed: null,
      contextWindow: null,
      permission: null,
    });
    mocks.readAgentScreen.mockReturnValueOnce([
      'Claude Code v2.1.358',
      `> ${buildProjectBriefMessage('')}`,
      'Read 1 file',
      "• Ready. What's the task?",
    ].join('\n'));

    const latestRecord = get(structuredSessions)[record.id];
    const resolved = await resolveReferencedTerminalThreads([record.id], [latestRecord]);
    expect(resolved.get(record.id)).toEqual([]);
    expect(() => threadPrompt(
      `Check spacron-thread://${record.id}`,
      [latestRecord],
      (id) => resolved.get(id) ?? recordItemsSnapshot(id),
    )).toThrow();
  });

  it('preserves bound nativeSessionId when a terminal thread exits so its transcript remains readable', async () => {
    mocks.spawn.mockResolvedValueOnce(105);
    const record = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    await launchTerminalThread(record.id, { command: 'claude' });
    mocks.getBoundTranscript.mockReturnValueOnce('sess-after-exit');

    for (const listener of mocks.exitListeners) listener({ sessionId: 105 });
    expect(getTerminalThreadSessionId(record.id)).toBeNull();
    expect(get(structuredSessions)[record.id].nativeSessionId).toBe('sess-after-exit');

    mocks.readTranscript.mockResolvedValueOnce({
      sessionId: 'sess-after-exit',
      revision: 'rev-1',
      unchanged: false,
      messages: [
        { id: 'u1', kind: 'user', text: 'Summarize build error' },
        { id: 'a1', kind: 'assistant', text: 'Missing export in index.ts' },
      ],
      busy: false,
      truncated: false,
      model: null,
      effort: null,
      contextUsed: null,
      contextWindow: null,
      permission: null,
    });

    const items = await readTerminalThreadMessages(record.id);
    expect(items.map((item) => `${item.kind}:${item.text}`)).toEqual([
      'user:Summarize build error',
      'assistant:Missing export in index.ts',
    ]);
  });

  it('formats a dragged chat thread for pasting into a terminal thread and links both threads', async () => {
    mocks.spawn.mockResolvedValueOnce(110);
    const chatRecord = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    updateStandaloneStructuredRecord(chatRecord.id, { title: 'Auth refactor', titleAuto: false });
    syncTerminalTranscriptIntoRecord(chatRecord.id, [
      { id: 'u1', kind: 'user', text: 'Where is token refresh handled?' },
      { id: 'a1', kind: 'assistant', text: 'In src/lib/auth/refresh.ts.' },
    ]);

    const termRecord = createProjectListChatRecord({
      projectId: 'proj-1',
      cwd: '/repo',
      provider: 'claude',
    });
    await launchTerminalThread(termRecord.id, { command: 'aider' });
    expect(findTerminalThreadRecordId(110)).toBe(termRecord.id);

    const dropped = await formatThreadDropForTerminal(chatRecord.id, termRecord.id);
    expect(dropped.title).toBe('Auth refactor');
    expect(dropped.text).toContain('Context from thread "Auth refactor"');
    expect(dropped.text).toContain('Where is token refresh handled?');
    expect(dropped.text).toContain('In src/lib/auth/refresh.ts.');
    expect(get(structuredSessions)[termRecord.id].linkedThreads).toContain(chatRecord.id);

    // Dropping a terminal thread onto itself is rejected cleanly.
    await expect(formatThreadDropForTerminal(termRecord.id, termRecord.id)).rejects.toThrow(/thread you are in/i);
  });
});
