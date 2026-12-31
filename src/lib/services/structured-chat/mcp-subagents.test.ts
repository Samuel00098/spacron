import { beforeEach, describe, expect, it, vi } from 'vitest';

// The parent chat's record and the pane/session plumbing this engine talks to.
const terminalMock = vi.hoisted(() => ({
  list: [] as { id: number; isRunning: boolean; lastExitCode?: number | null }[],
  listeners: [] as ((list: { id: number; isRunning: boolean; lastExitCode?: number | null }[]) => void)[],
}));

const parentMock = vi.hoisted(() => ({
  record: { id: 'ss_parent', projectId: 'proj-parent', cwd: '/parent/cwd' } as {
    id: string; projectId: string | null; cwd: string; listChat?: boolean; standalone?: boolean;
  } | null,
  snapshot: vi.fn(),
}));

// These engine tests supply their own parent record and do not run workspace autosave.
vi.mock('$lib/stores/workspace', () => ({ switchToProject: vi.fn() }));

vi.mock('$lib/stores/terminal', () => {
  return {
    prepareSessionBrief: vi.fn(async () => '/project/.spacron/project-brief/SKILL.md'),
    getAgentDisplayName: vi.fn((agent: string) => agent),
    getActiveTerminalProjectId: vi.fn(() => 'test-project'),
    killSession: vi.fn(async () => {}),
    sessions: {
      subscribe: (cb: (list: typeof terminalMock.list) => void) => {
        terminalMock.listeners.push(cb);
        cb(terminalMock.list);
        return () => {};
      },
    },
    setSessionWorktree: vi.fn(),
    spawnAgentPreset: vi.fn(async (preset, cwd, opts) => {
      opts?.onSessionCreated?.(99);
      return 99;
    }),
  };
});

vi.mock('$lib/stores/mcpBridge', () => {
  return {
    registerAgent: vi.fn(async () => {}),
    unregisterAgent: vi.fn(async () => {}),
  };
});

vi.mock('$lib/services/orchestrator/worktree-manager', () => {
  return {
    createTaskWorktree: vi.fn(async () => ({
      path: '/mock/worktree/path',
      branch: 'worktree/mcp_test_branch',
      baseCommit: 'abc1234',
    })),
  };
});

vi.mock('$lib/services/orchestrator/terminal-lease', () => {
  return {
    sendOrchestratorFollowUpWhenReady: vi.fn(async () => true),
  };
});

const layoutMock = vi.hoisted(() => ({
  setRightSidebarVisible: vi.fn(),
}));

vi.mock('$lib/stores/layout', () => ({
  setRightSidebarVisible: (...args: unknown[]) => layoutMock.setRightSidebarVisible(...args),
}));

vi.mock('$lib/stores/layoutControl', () => {
  return {
    requestRoomControl: vi.fn(),
  };
});

const chatNavMock = vi.hoisted(() => ({
  showStandaloneStructuredChat: vi.fn(),
  showProjectListChat: vi.fn(),
}));

vi.mock('$lib/stores/chatNavigation', () => {
  return {
    showStandaloneStructuredChat: (...args: unknown[]) => chatNavMock.showStandaloneStructuredChat(...args),
    showProjectListChat: (...args: unknown[]) => chatNavMock.showProjectListChat(...args),
  };
});

// Reached lazily by the engine: the parent's record, and the place its children
// are persisted.
vi.mock('./session-store', () => {
  return {
    recordForPane: vi.fn(() => parentMock.record),
    structuredSessions: {
      subscribe: (cb: (records: Record<string, NonNullable<typeof parentMock.record>>) => void) => {
        const record = parentMock.record;
        cb(record ? { [record.id]: record } : {});
        return () => {};
      },
    },
    recordSubagentSnapshot: (...args: unknown[]) => parentMock.snapshot(...args),
  };
});

import {
  answerMcpSubagent,
  attachMcpSubagent,
  cancelMcpSubagent,
  cleanSubagentAssignment,
  clearMcpSubagents,
  deriveSubagentTitle,
  getParentForChildSession,
  handleSubagentReport,
  isTrackedChildOfAny,
  linkChildToParentSession,
  listMcpSubagents,
  openMcpParentSession,
  openMcpSubagentPane,
  restoreMcpSubagents,
  spawnMcpSubagent,
  subscribeAllMcpSubagents,
  subscribeMcpSubagents,
  syncSubagentTitle,
} from './mcp-subagents';
import type { StructuredChatProvider } from './provider';
import { registerStructuredChatProvider, startStructuredChat, sendStructuredChat, closeStructuredChat, getStructuredParent, getStructuredSubagents, openStructuredParent, openStructuredSubagent, spawnStructuredSubagent } from './registry';

it('briefs a structured provider on its first task and sends subsequent tasks as written', async () => {
  const send = vi.fn(async () => {});
  const agent = 'test-shared-brief-provider';
  registerStructuredChatProvider({
    agent,
    get: () => null,
    start: vi.fn(async () => {}),
    send,
    close: vi.fn(async () => {}),
    setModel: vi.fn(),
  } as unknown as StructuredChatProvider);

  await startStructuredChat(agent, 900, '/worktree');
  await Promise.all([
    sendStructuredChat(agent, 900, 'First task', ['image.png']),
    sendStructuredChat(agent, 900, 'Second task'),
  ]);
  expect(send).toHaveBeenNthCalledWith(1, 900, expect.stringContaining('/project/.spacron/project-brief/SKILL.md'), ['image.png']);
  expect(send).toHaveBeenNthCalledWith(2, 900, 'Second task', []);
  await closeStructuredChat(agent, 900);
});

/** Wait for the fire-and-forget persistence write (a lazy import + microtask). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Make the terminal store report this session list, as the app does on every change. */
function emitSessions(list: typeof terminalMock.list) {
  terminalMock.list = list;
  for (const listener of terminalMock.listeners) listener(list);
}

describe('Spacron MCP subagents engine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearMcpSubagents();
    parentMock.record = { id: 'ss_parent', projectId: 'proj-parent', cwd: '/parent/cwd' };
    terminalMock.list = [];
  });

  it('spawns a child subagent in main by default without creating a worktree', async () => {
    const { createTaskWorktree } = await import('$lib/services/orchestrator/worktree-manager');
    const parentSessionId = 42;
    let fired = false;
    const unsub = subscribeMcpSubagents(parentSessionId, () => {
      fired = true;
    });

    const sub = await spawnMcpSubagent(parentSessionId, 'Review security in auth flow', { preset: 'claude' });

    expect(sub).toBeDefined();
    expect(sub.agent).toBe('claude');
    expect(sub.childSessionId).toBe(99);
    expect(sub.branch).toBeUndefined();
    expect(createTaskWorktree).not.toHaveBeenCalled();
    expect(sub.status).toBe('running');
    expect(sub.assignment).toBe('Review security in auth flow');
    expect(sub.origin).toBe('spacron');
    expect(sub.parentRecordId).toBe('ss_parent');
    expect(fired).toBe(true);

    const list = listMcpSubagents(parentSessionId);
    expect(list.some((s) => s.id === sub.id)).toBe(true);
    unsub();
  });

  it('creates an isolated worktree only when workspace is explicitly new_worktree', async () => {
    const { createTaskWorktree } = await import('$lib/services/orchestrator/worktree-manager');
    const sub = await spawnMcpSubagent(420, 'Isolated work', { preset: 'claude', workspace: 'new_worktree' });

    expect(createTaskWorktree).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-parent' }));
    expect(sub.branch).toBe('worktree/mcp_test_branch');
  });

  it('derives the project and folder from the parent record, not the active project', async () => {
    const { createTaskWorktree } = await import('$lib/services/orchestrator/worktree-manager');
    const { spawnAgentPreset } = await import('$lib/stores/terminal');
    vi.mocked(createTaskWorktree).mockRejectedValueOnce(new Error('not a git repo'));

    await spawnMcpSubagent(43, 'Work in the parent folder', { preset: 'codex', workspace: 'new_worktree' });

    expect(createTaskWorktree).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-parent' }));
    expect(spawnAgentPreset).toHaveBeenCalledWith(
      'codex',
      '/parent/cwd',
      expect.objectContaining({ projectId: 'proj-parent', activate: false }),
    );
  });

  it('falls back to the active project when the pane has no record yet', async () => {
    const { spawnAgentPreset } = await import('$lib/stores/terminal');
    parentMock.record = null;

    const sub = await spawnMcpSubagent(44, 'No record yet', { preset: 'pi' });

    expect(spawnAgentPreset).toHaveBeenCalledWith(
      'pi',
      undefined,
      expect.objectContaining({ projectId: 'test-project', activate: false }),
    );
    expect(sub.parentRecordId).toBeNull();
  });

  it('persists child state on the parent record', async () => {
    const parentSessionId = 45;
    const sub = await spawnMcpSubagent(parentSessionId, 'Lint files', { preset: 'claude' });
    await settle();
    expect(parentMock.snapshot).toHaveBeenCalledWith('ss_parent', [expect.objectContaining({ id: sub.id })]);

    handleSubagentReport(99, 'done', 'All 40 files pass ESLint.');
    await settle();
    expect(parentMock.snapshot).toHaveBeenLastCalledWith(
      'ss_parent',
      [expect.objectContaining({ id: sub.id, status: 'completed', output: 'All 40 files pass ESLint.' })],
    );
  });

  it('never treats an exit without a final report as a completion', async () => {
    const parentSessionId = 46;
    const sub = await spawnMcpSubagent(parentSessionId, 'Long task', { preset: 'claude' });

    emitSessions([{ id: 99, isRunning: false, lastExitCode: 1 }]);

    const ended = listMcpSubagents(parentSessionId).find((s) => s.id === sub.id);
    expect(ended?.status).toBe('exited');
    expect(ended?.exit).toMatchObject({ clean: false, code: 1 });
    expect(ended?.output).toBeUndefined();
    expect(ended?.log?.some((entry) => entry.kind === 'exit')).toBe(true);
  });

  it('rebuilds the panel from the record and marks a vanished child as lost', async () => {
    const child = {
      id: 'mcp_sub_1_99',
      parentSessionId: 1,
      parentRecordId: 'ss_parent',
      origin: 'spacron' as const,
      childSessionId: 99,
      agent: 'claude',
      assignment: 'Old task',
      status: 'running' as const,
      startedAt: Date.now() - 60_000,
    };

    restoreMcpSubagents(47, 'ss_parent', [child]);
    const lost = listMcpSubagents(47)[0];
    expect(lost.id).toBe('mcp_sub_1_99');
    expect(lost.status).toBe('lost');
    expect(lost.exit?.clean).toBe(false);

    // A child whose session is still running is reattached instead.
    emitSessions([{ id: 99, isRunning: true }]);
    restoreMcpSubagents(48, 'ss_parent', [child]);
    expect(listMcpSubagents(48)[0].status).toBe('running');
  });

  it('opens the subagent pane in the workspace using requestRoomControl', async () => {
    const { requestRoomControl } = await import('$lib/stores/layoutControl');
    const parentSessionId = 49;
    const sub = await spawnMcpSubagent(parentSessionId, 'Run build', { preset: 'codex' });

    openMcpSubagentPane(sub.id);
    expect(requestRoomControl).toHaveBeenCalledWith('focus', 'agent:99');

    // Also through registry
    openStructuredSubagent(sub.id);
    expect(requestRoomControl).toHaveBeenCalledTimes(2);
  });

  it('handles answering a subagent that needs input', async () => {
    const parentSessionId = 50;
    const sub = await spawnMcpSubagent(parentSessionId, 'Migrate DB', { preset: 'pi' });

    // Simulate agent asking for input
    handleSubagentReport(99, 'needs_input', 'Which migration target?');
    const updated = listMcpSubagents(parentSessionId).find((s) => s.id === sub.id);
    expect(updated?.status).toBe('needs-input');
    expect(updated?.question).toBe('Which migration target?');

    // Submit answer
    await answerMcpSubagent(sub.id, 'Target: v2_user_accounts');
    const answered = listMcpSubagents(parentSessionId).find((s) => s.id === sub.id);
    expect(answered?.status).toBe('running');
    expect(answered?.answer).toBe('Target: v2_user_accounts');
    expect(answered?.question).toBeUndefined();
  });

  it('cancels/kills a subagent and cleans up MCP registration', async () => {
    const { killSession } = await import('$lib/stores/terminal');
    const { unregisterAgent } = await import('$lib/stores/mcpBridge');
    const parentSessionId = 51;
    const sub = await spawnMcpSubagent(parentSessionId, 'Long task', { preset: 'antigravity' });

    await cancelMcpSubagent(sub.id);
    expect(killSession).toHaveBeenCalledWith(99);
    expect(unregisterAgent).toHaveBeenCalledWith(99);

    const cancelled = listMcpSubagents(parentSessionId).find((s) => s.id === sub.id);
    expect(cancelled?.status).toBe('cancelled');
    expect(cancelled?.completedAt).toBeDefined();
    expect(cancelled?.childSessionId).toBeUndefined();
    handleSubagentReport(99, 'done', 'Late completion');

    // The kill is not read back as an unexpected exit.
    emitSessions([{ id: 99, isRunning: false, lastExitCode: 1 }]);
    expect(listMcpSubagents(parentSessionId).find((s) => s.id === sub.id)?.status).toBe('cancelled');
  });

  it('opens chat children in the preferred view and reverses it for modified clicks', async () => {
    const { structuredChatPanes } = await import('./panes');
    const { subagentOpenIn } = await import('./subagent-pane-policy');
    const { sideChats, removeSideChat } = await import('./side-chats');
    const { get } = await import('$lib/stores/storeCompat');
    const { requestRoomControl } = await import('$lib/stores/layoutControl');
    emitSessions([{ id: 99, isRunning: true }]);
    restoreMcpSubagents(51, 'ss_parent', [{
      id: 'child-view', parentSessionId: 51, childSessionId: 99, agent: 'codex',
      view: 'chat', assignment: 'Review', status: 'running', startedAt: 123,
    }]);
    structuredChatPanes.set({ 99: 'codex' });
    const previous = get(subagentOpenIn);
    try {
      subagentOpenIn.set('side');
      openStructuredSubagent('child-view');
      expect(get(sideChats).list).toMatchObject([{ paneId: 99, subagent: true }]);
      openStructuredSubagent('child-view', { ctrlKey: true, metaKey: false, button: 0 });
      expect(get(sideChats).list).toHaveLength(0);
      expect(requestRoomControl).toHaveBeenCalledWith('focus', 'agent:99');
      subagentOpenIn.set('main');
      openStructuredSubagent('child-view', { ctrlKey: false, metaKey: false, button: 1 });
      expect(get(sideChats).show?.paneId).toBe(99);
    } finally {
      removeSideChat(99);
      subagentOpenIn.set(previous);
      structuredChatPanes.set({});
    }
  });

  it('stops the structured provider as well as closing the child pane', async () => {
    const { structuredChatPanes } = await import('./panes');
    const { cancelStructuredSubagent, structuredChatProvider } = await import('./registry');
    const { killSession } = await import('$lib/stores/terminal');
    const provider = structuredChatProvider('codex')!;
    const close = vi.spyOn(provider, 'close').mockResolvedValue(undefined);
    const child = {
      id: 'structured-child', parentSessionId: 51, childSessionId: 99, agent: 'codex',
      view: 'chat' as const, assignment: 'Long task', status: 'running' as const, startedAt: 123,
    };
    emitSessions([{ id: 99, isRunning: true }]);
    restoreMcpSubagents(51, 'ss_parent', [child]);
    structuredChatPanes.set({ 99: 'codex' });

    try {
      await cancelStructuredSubagent('codex', 51, child.id);
      expect(close).toHaveBeenCalledWith(99);
      expect(killSession).toHaveBeenCalledWith(99);
      expect(listMcpSubagents(51)[0]).toMatchObject({ status: 'cancelled', childSessionId: undefined });
    } finally {
      close.mockRestore();
      structuredChatPanes.set({});
    }
  });

  it('keeps multiple children independent in the same parent chat', async () => {
    const first = await attachMcpSubagent(51, {
      childSessionId: 201, preset: 'codex', assignment: 'Review code', view: 'terminal',
    });
    const second = await attachMcpSubagent(51, {
      childSessionId: 202, preset: 'antigravity', assignment: 'Review design', view: 'terminal',
    });
    expect(listMcpSubagents(51).map((child) => child.id)).toEqual([first.id, second.id]);
    await cancelMcpSubagent(first.id);
    expect(listMcpSubagents(51).map((child) => child.status)).toEqual(['cancelled', 'running']);
  });

  it('updates subagent status on completion report', async () => {
    const parentSessionId = 52;
    const sub = await spawnMcpSubagent(parentSessionId, 'Lint files', { preset: 'claude' });

    handleSubagentReport(99, 'done', 'All 40 files pass ESLint.');
    const completed = listMcpSubagents(parentSessionId).find((s) => s.id === sub.id);
    expect(completed?.status).toBe('completed');
    expect(completed?.output).toBe('All 40 files pass ESLint.');
    expect(completed?.completedAt).toBeDefined();
  });

  it('auto-closes a completed pane once and keeps the child result', async () => {
    const { autoCloseCompletedSubagents } = await import('./subagent-pane-policy');
    const { killSession } = await import('$lib/stores/terminal');
    autoCloseCompletedSubagents.set(true);
    try {
      const sub = await spawnMcpSubagent(61, 'Check the result', { preset: 'claude' });
      handleSubagentReport(99, 'needs_input', 'Confirm the scope');
      expect(killSession).not.toHaveBeenCalled();
      handleSubagentReport(99, 'done', 'Verified');
      handleSubagentReport(99, 'done', 'Verified');
      await vi.waitFor(() => expect(killSession).toHaveBeenCalledTimes(1));
      expect(listMcpSubagents(61)).toEqual([
        expect.objectContaining({ id: sub.id, status: 'completed', output: 'Verified', childSessionId: undefined }),
      ]);
    } finally {
      autoCloseCompletedSubagents.set(false);
    }
  });

  it('manually closes and removes a child, persisting an empty panel for its parent', async () => {
    const { closeMcpSubagentPane, removeMcpSubagent } = await import('./mcp-subagents');
    const { killSession } = await import('$lib/stores/terminal');
    const sub = await spawnMcpSubagent(62, 'Check the result', { preset: 'claude' });
    await closeMcpSubagentPane(sub.id);
    expect(killSession).not.toHaveBeenCalled();
    handleSubagentReport(99, 'done', 'Verified');
    await closeMcpSubagentPane(sub.id);
    expect(killSession).toHaveBeenCalledTimes(1);
    expect(listMcpSubagents(62)[0].output).toBe('Verified');
    await removeMcpSubagent(sub.id);
    expect(killSession).toHaveBeenCalledTimes(1);
    expect(listMcpSubagents(62)).toEqual([]);
    expect(parentMock.snapshot).toHaveBeenLastCalledWith('ss_parent', []);
  });

  it('cancels an active pane when its card is removed', async () => {
    const { removeMcpSubagent } = await import('./mcp-subagents');
    const { killSession } = await import('$lib/stores/terminal');
    const sub = await spawnMcpSubagent(63, 'Long task', { preset: 'claude' });
    await removeMcpSubagent(sub.id);
    expect(killSession).toHaveBeenCalledOnce();
    expect(listMcpSubagents(63)).toEqual([]);
    expect(parentMock.snapshot).toHaveBeenLastCalledWith('ss_parent', []);
  });

  it('integrates seamlessly with getStructuredSubagents and spawnStructuredSubagent in registry', async () => {
    const parentSessionId = 53;
    const sub = await spawnStructuredSubagent('claude', parentSessionId, 'Test via registry');
    expect(sub).toBeDefined();

    const list = getStructuredSubagents('claude', parentSessionId);
    expect(list.some((s) => s.id === sub?.id)).toBe(true);
    // Claude has no native subagent spawn here, so the child is Spacron-managed.
    expect(list.find((s) => s.id === sub?.id)?.origin).toBe('spacron');
  });

  it('attaches structured-chat delegated children with clean task text and tracks sidebar nesting', async () => {
    let globalFires = 0;
    const unsubGlobal = subscribeAllMcpSubagents(() => { globalFires += 1; });
    const rawDelegated = 'Research competitors for Why I Saved This\n\nCommit your work on your branch as you go.\nWhen you are FINISHED, write your summary to C:/repo/.spacron/reports/Nova.md';
    expect(cleanSubagentAssignment(rawDelegated)).toBe('Research competitors for Why I Saved This');

    const child = await attachMcpSubagent(60, {
      childSessionId: 120,
      preset: 'grok',
      name: 'Nova',
      assignment: rawDelegated,
      branch: 'worktree/grok-research',
      cwd: '/mock/worktree',
      view: 'chat',
      structuredAgent: 'grok',
    });

    expect(child).toMatchObject({
      parentSessionId: 60,
      childSessionId: 120,
      agent: 'grok',
      name: 'Nova',
      view: 'chat',
      assignment: 'Research competitors for Why I Saved This',
      branch: 'worktree/grok-research',
      status: 'running',
    });
    expect(globalFires).toBeGreaterThan(0);
    expect(isTrackedChildOfAny(120, new Set([60, 120]))).toBe(true);
    expect(isTrackedChildOfAny(120, new Set([999]))).toBe(false);
    unsubGlobal();
  });

  it('resolves and navigates back to a project parent agent from a child sub-agent', async () => {
    const { requestRoomControl } = await import('$lib/stores/layoutControl');
    vi.mocked(requestRoomControl).mockClear();

    await attachMcpSubagent(61, {
      childSessionId: 121,
      preset: 'grok',
      name: 'Nova',
      assignment: 'Audit pricing',
      view: 'chat',
      structuredAgent: 'grok',
    });

    expect(getParentForChildSession(121)).toMatchObject({
      parentSessionId: 61,
      parentRecordId: 'ss_parent',
    });
    expect(getStructuredParent(121)?.parentSessionId).toBe(61);
    expect(getParentForChildSession(9999)).toBeNull();

    expect(openStructuredParent(121)).toBe(true);
    expect(requestRoomControl).toHaveBeenCalledWith('focus', 'agent:61');
    expect(openMcpParentSession(9999)).toBe(false);
  });

  it('resolves and navigates back to a terminal parent linked via linkChildToParentSession', async () => {
    const { requestRoomControl } = await import('$lib/stores/layoutControl');
    vi.mocked(requestRoomControl).mockClear();

    let notified = 0;
    const unsub = subscribeAllMcpSubagents(() => { notified += 1; });
    linkChildToParentSession(222, 77);
    unsub();

    expect(notified).toBe(1);
    expect(getParentForChildSession(222)).toEqual({
      parentSessionId: 77,
      parentRecordId: null,
      subagent: null,
    });
    expect(openMcpParentSession(222)).toBe(true);
    expect(requestRoomControl).toHaveBeenCalledWith('focus', 'agent:77');
  });

  it('navigates back to a standalone parent chat when parentSessionId is negative', async () => {
    chatNavMock.showStandaloneStructuredChat.mockClear();
    parentMock.record = { id: 'ss_standalone_parent', projectId: null, cwd: '/scratch', standalone: true };

    await attachMcpSubagent(-42, {
      childSessionId: 125,
      preset: 'claude',
      name: 'Atlas',
      assignment: 'Summarize notes',
      view: 'chat',
      structuredAgent: 'claude',
    });

    expect(openMcpParentSession(125)).toBe(true);
    await vi.waitFor(() => expect(chatNavMock.showStandaloneStructuredChat).toHaveBeenCalledWith('ss_standalone_parent'));
  });

  it('reopens a project list chat in its project when returning from a child', async () => {
    const { switchToProject } = await import('$lib/stores/workspace');
    chatNavMock.showStandaloneStructuredChat.mockClear();
    parentMock.record = {
      id: 'ss_project_chat',
      projectId: 'proj-parent',
      cwd: '/parent/cwd',
      listChat: true,
    };
    const child = await attachMcpSubagent(-43, {
      childSessionId: 126,
      preset: 'claude',
      name: 'Atlas',
      assignment: 'Check the project',
      view: 'chat',
    });

    expect(child.parentRecordId).toBe('ss_project_chat');
    layoutMock.setRightSidebarVisible.mockClear();
    expect(openMcpParentSession(126)).toBe(true);
    await vi.waitFor(() => expect(chatNavMock.showProjectListChat).toHaveBeenCalledWith('proj-parent', 'ss_project_chat'));
    await vi.waitFor(() => expect(layoutMock.setRightSidebarVisible).toHaveBeenCalledWith(false));
    expect(switchToProject).toHaveBeenCalledWith('proj-parent');
    expect(chatNavMock.showStandaloneStructuredChat).not.toHaveBeenCalled();
  });

  it('derives a clean thread title from verbose prompts and syncs user renames', async () => {
    expect(
      deriveSubagentTitle('Do a concise, read-only overview research pass on this repository (do not modify any files)'),
    ).toBe('Overview research pass on this repository');

    const child = await attachMcpSubagent(88, {
      childSessionId: 301,
      preset: 'codex',
      name: 'Codex',
      assignment: 'Do a concise, read-only overview research pass on this repository (do not modify any files)',
      view: 'chat',
    });
    expect(child.title).toBe('Overview research pass on this repository');

    syncSubagentTitle(301, 'Custom repo summary');
    expect(listMcpSubagents(88)[0].title).toBe('Custom repo summary');
  });
});
