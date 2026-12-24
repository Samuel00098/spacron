import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from '$lib/stores/storeCompat';
import type { StructuredChatState } from './codex-session';

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let currentState: StructuredChatState | null = null;
  const liveIds = new Set<number>();
  return {
    listeners,
    liveIds,
    setState(next: StructuredChatState | null) {
      currentState = next;
      if (next) for (const fn of listeners) fn();
    },
    getState: () => currentState,
    createTerminalSession: vi.fn(),
    createOutputTerminalSession: vi.fn(),
    appendOutputTerminalSession: vi.fn(),
    finishOutputTerminalSession: vi.fn(),
    updateSessionTitle: vi.fn(),
    setActiveSession: vi.fn(),
    setActiveTerminalProject: vi.fn(),
    sendPromptToSession: vi.fn(),
    requestRevealTerminalTab: vi.fn(),
    showToast: vi.fn(),
    exitListeners: [] as Array<(e: { sessionId: number }) => void>,
  };
});

vi.mock('$lib/services/embeddedCommand', () => ({
  detectShellKind: () => 'pwsh',
}));

vi.mock('$lib/stores/layout', () => ({
  requestRevealTerminalTab: mocks.requestRevealTerminalTab,
}));

vi.mock('$lib/stores/layoutControl', () => ({
  layoutSnapshot: writable({ ambient: 'focus', rooms: [], splitSlots: [], expandedRoom: null }),
}));

vi.mock('$lib/stores/notification', () => ({
  showToast: mocks.showToast,
}));

vi.mock('$lib/stores/workspace', () => ({
  activeProject: writable({ id: 'proj-1', name: 'spacron', root_path: '/repo' }),
}));

vi.mock('$lib/stores/terminal', () => ({
  createTerminalSession: (...args: unknown[]) => mocks.createTerminalSession(...args),
  createOutputTerminalSession: (...args: unknown[]) => mocks.createOutputTerminalSession(...args),
  appendOutputTerminalSession: (...args: unknown[]) => mocks.appendOutputTerminalSession(...args),
  finishOutputTerminalSession: (...args: unknown[]) => mocks.finishOutputTerminalSession(...args),
  updateSessionTitle: (...args: unknown[]) => mocks.updateSessionTitle(...args),
  setActiveSession: (...args: unknown[]) => mocks.setActiveSession(...args),
  setActiveTerminalProject: (...args: unknown[]) => mocks.setActiveTerminalProject(...args),
  sendPromptToSession: (...args: unknown[]) => mocks.sendPromptToSession(...args),
  getActiveTerminalProjectId: () => 'proj-1',
  getSessionOutputLength: () => 12,
  hasLiveTerminalSession: (id: number) => mocks.liveIds.has(id),
  noProjectTerminalId: (chatId?: string | null) => (chatId ? `__no_project_chat__:${chatId}` : '__no_project__'),
  onSessionExit: (cb: (e: { sessionId: number }) => void) => {
    mocks.exitListeners.push(cb);
    return () => {};
  },
}));

vi.mock('./registry', () => ({
  structuredChatProvider: () => ({
    get: () => mocks.getState(),
    subscribe: (fn: () => void) => {
      mocks.listeners.add(fn);
      return () => mocks.listeners.delete(fn);
    },
  }),
}));

vi.mock('./session-store', () => ({
  structuredSessions: writable({
    'rec-1': {
      id: 'rec-1',
      projectId: 'proj-1',
      cwd: '/repo',
      nativeSessionId: 'sess-xyz',
    },
  }),
  recordForPane: () => ({
    id: 'rec-1',
    projectId: 'proj-1',
    cwd: '/repo',
    nativeSessionId: 'sess-xyz',
  }),
}));

import {
  __resetBackgroundTaskViewersForTests,
  buildBackgroundTaskWatchCommand,
  openBackgroundTaskInTerminal,
} from './background-task-terminal';

beforeEach(() => {
  __resetBackgroundTaskViewersForTests();
  mocks.listeners.clear();
  mocks.liveIds.clear();
  mocks.setState(null);
  mocks.createTerminalSession.mockReset();
  mocks.createOutputTerminalSession.mockReset();
  mocks.appendOutputTerminalSession.mockReset();
  mocks.finishOutputTerminalSession.mockReset();
  mocks.updateSessionTitle.mockReset();
  mocks.setActiveSession.mockReset();
  mocks.setActiveTerminalProject.mockReset();
  mocks.sendPromptToSession.mockReset();
  mocks.requestRevealTerminalTab.mockReset();
  mocks.showToast.mockReset();
});

describe('background task terminal viewer', () => {
  it('builds safe tail commands across pwsh, cmd, and sh for explicit output files', () => {
    const task = { id: 'b1', description: "Run dev's server", outputFile: "/tmp/o'ne/b1.output" };
    const pwsh = buildBackgroundTaskWatchCommand({ task, agent: 'claude', shellKind: 'pwsh' });
    expect(pwsh).toContain("Get-Content -LiteralPath $p -Wait -Tail 200");
    expect(pwsh).toContain("'/tmp/o''ne/b1.output'");

    const sh = buildBackgroundTaskWatchCommand({ task, agent: 'claude', shellKind: 'sh' });
    expect(sh).toContain('tail -n 200 -f');
    expect(sh).toContain(`'/tmp/o'\\''ne/b1.output'`);

    const cmd = buildBackgroundTaskWatchCommand({ task, agent: 'claude', shellKind: 'cmd' });
    expect(cmd).toContain('powershell -NoLogo -NoProfile -Command');
  });

  it('builds a Claude temp-dir lookup command when outputFile is not yet present, and returns null for Codex', () => {
    const claudeCmd = buildBackgroundTaskWatchCommand({
      task: { id: 'b64t2jxcl', description: 'Run tests' },
      agent: 'claude',
      nativeSessionId: 'sess-123',
      shellKind: 'pwsh',
    });
    expect(claudeCmd).toContain('b64t2jxcl.output');
    expect(claudeCmd).toContain('sess-123');

    const codexCmd = buildBackgroundTaskWatchCommand({
      task: { id: 'c1', description: 'npm run dev' },
      agent: 'codex',
      shellKind: 'pwsh',
    });
    expect(codexCmd).toBeNull();
  });

  it('opens a shell terminal tailing Claude outputFile and focuses it on repeat clicks', async () => {
    mocks.createTerminalSession.mockImplementation(async () => {
      mocks.liveIds.add(55);
      return 55;
    });

    const id1 = await openBackgroundTaskInTerminal({
      chatSessionId: -10,
      agent: 'claude',
      task: { id: 'b1', description: 'Run dev server', outputFile: 'C:\\Temp\\b1.output' },
      cwd: '/repo',
      savedThreadId: 'rec-1',
    });
    expect(id1).toBe(55);
    expect(mocks.createTerminalSession).toHaveBeenCalledTimes(1);
    expect(mocks.updateSessionTitle).toHaveBeenCalledWith(55, 'Run dev server');
    expect(mocks.setActiveSession).toHaveBeenCalledWith(55);
    expect(mocks.requestRevealTerminalTab).toHaveBeenCalledTimes(1);
    expect(mocks.sendPromptToSession).toHaveBeenCalledWith(
      55,
      expect.stringContaining("Get-Content -LiteralPath $p -Wait -Tail 200"),
    );

    // Clicking View again focuses the existing tab instead of spawning another terminal.
    const id2 = await openBackgroundTaskInTerminal({
      chatSessionId: -10,
      agent: 'claude',
      task: { id: 'b1', description: 'Run dev server', outputFile: 'C:\\Temp\\b1.output' },
      cwd: '/repo',
      savedThreadId: 'rec-1',
    });
    expect(id2).toBe(55);
    expect(mocks.createTerminalSession).toHaveBeenCalledTimes(1);
    expect(mocks.requestRevealTerminalTab).toHaveBeenCalledTimes(2);

    // A phone opens the same terminal without moving the desktop.
    mocks.setActiveSession.mockClear();
    expect(await openBackgroundTaskInTerminal({
      chatSessionId: -10,
      agent: 'claude',
      task: { id: 'b1', description: 'Run dev server', outputFile: 'C:\\Temp\\b1.output' },
      savedThreadId: 'rec-1',
      reveal: false,
    })).toBe(55);
    expect(mocks.setActiveSession).not.toHaveBeenCalled();
    expect(mocks.requestRevealTerminalTab).toHaveBeenCalledTimes(2);
  });

  it('opens a live output terminal for Codex background commands and streams deltas until completion', async () => {
    mocks.setState({
      status: 'ready',
      error: null,
      items: [{ id: 'c1', kind: 'tool', text: '', toolName: 'shell', toolInput: 'npm run dev', toolOutput: 'listening on :3000\n', toolStatus: 'running' }],
      models: [],
      model: null,
      effort: null,
      access: 'ask',
      threadId: 't1',
      approvals: [],
      subagents: [],
      backgroundTasks: [{ id: 'c1', description: 'npm run dev', command: 'npm run dev' }],
      contextUsed: null,
      contextWindow: null,
    });
    mocks.createOutputTerminalSession.mockImplementation(() => {
      mocks.liveIds.add(900_000_000);
      return 900_000_000;
    });

    const termId = await openBackgroundTaskInTerminal({
      chatSessionId: -20,
      agent: 'codex',
      task: { id: 'c1', description: 'npm run dev', command: 'npm run dev' },
      cwd: '/repo',
      savedThreadId: 'rec-1',
    });
    expect(termId).toBe(900_000_000);
    expect(mocks.createOutputTerminalSession).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'proj-1',
      title: 'npm run dev',
      initialOutput: expect.stringContaining('listening on :3000'),
    }));
    expect(mocks.requestRevealTerminalTab).toHaveBeenCalledTimes(1);

    // Stream a new output delta.
    mocks.setState({
      ...mocks.getState()!,
      items: [{ id: 'c1', kind: 'tool', text: '', toolName: 'shell', toolInput: 'npm run dev', toolOutput: 'listening on :3000\nGET / 200\n', toolStatus: 'running' }],
    });
    expect(mocks.appendOutputTerminalSession).toHaveBeenCalledWith(900_000_000, 'GET / 200\n');

    // Finish the background task.
    mocks.setState({
      ...mocks.getState()!,
      items: [{ id: 'c1', kind: 'tool', text: '', toolName: 'shell', toolInput: 'npm run dev', toolOutput: 'listening on :3000\nGET / 200\n', toolStatus: 'done' }],
      backgroundTasks: [],
    });
    expect(mocks.finishOutputTerminalSession).toHaveBeenCalledWith(900_000_000, 0);
  });
});
