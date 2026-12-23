import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  kill: vi.fn(),
  exitListeners: [] as Array<(info: { sessionId: number }) => void>,
  ensureStarted: vi.fn((..._args: unknown[]) => Promise.resolve(-1)),
  hydrate: vi.fn((..._args: unknown[]) => Promise.resolve(-1)),
}));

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
import {
  createProjectListChatRecord,
  deleteStandaloneStructuredRecord,
  structuredSessions,
  updateStandaloneStructuredRecord,
} from './session-store';
import { emptyOrNewProjectListChat } from './standalone-structured';
import {
  __resetTerminalThreadsForTests,
  canSwitchTerminalThreadToChat,
  getTerminalThreadSessionId,
  launchTerminalThread,
  switchTerminalThreadToChat,
  switchThreadToTerminal,
  terminalThreadSessions,
} from './terminal-threads';

beforeEach(() => {
  __resetTerminalThreadsForTests();
  structuredSessions.set({});
  mocks.spawn.mockReset();
  mocks.kill.mockReset();
  mocks.kill.mockResolvedValue(undefined);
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

  it('launches a terminal-only agent as a threadHosted PTY and prevents empty-chat reuse', async () => {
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
    expect(updated.title).toBe('Aider');
    expect(canSwitchTerminalThreadToChat(updated)).toBe(false);

    // Clicking New thread must create a fresh chat rather than reusing the terminal thread.
    const fresh = emptyOrNewProjectListChat('proj-1', '/repo');
    expect(fresh.id).not.toBe(record.id);

    // Exiting the PTY detaches the thread cleanly so it can be relaunched.
    for (const listener of mocks.exitListeners) listener({ sessionId: 42 });
    expect(get(terminalThreadSessions)[record.id]).toBeUndefined();
    expect(get(structuredSessions)[record.id].lifecycle).toBe('detached');
  });

  it('switches a chat-capable thread to terminal and back to chat', async () => {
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

    const ptyId = await switchThreadToTerminal(record.id);
    expect(ptyId).toBe(77);
    expect(get(structuredSessions)[record.id].view).toBe('terminal');
    expect(get(structuredSessions)[record.id].title).toBe('Fix auth bug');
    expect(canSwitchTerminalThreadToChat(get(structuredSessions)[record.id])).toBe(true);

    const switchedBack = await switchTerminalThreadToChat(record.id);
    expect(switchedBack).toBe(true);
    expect(mocks.kill).toHaveBeenCalledWith(77);
    expect(get(structuredSessions)[record.id].view).toBe('chat');
    expect(getTerminalThreadSessionId(record.id)).toBeNull();
    expect(mocks.ensureStarted).toHaveBeenCalledWith(record.id);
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
});
