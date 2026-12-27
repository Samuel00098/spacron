import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  type Listener = () => void;
  const states = new Map<number, any>();
  const listeners = new Set<Listener>();
  const makeProvider = (agent: string, label: string) => ({
    agent,
    label,
    get: (id: number) => states.get(id) ?? null,
    subscribe: (listener: Listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    start: vi.fn(async (id: number) => {
      states.set(id, { status: 'ready', error: null, items: [], models: [], model: null, effort: null, access: 'ask', threadId: `${agent}-t`, approvals: [] });
      listeners.forEach((l) => l());
    }),
    send: vi.fn(async (id: number, text: string) => {
      const s = states.get(id);
      states.set(id, { ...s, items: [...(s?.items ?? []), { id: 'u1', kind: 'user', text }] });
      listeners.forEach((l) => l());
    }),
    close: vi.fn(async (id: number) => { states.delete(id); listeners.forEach((l) => l()); }),
    setModel: vi.fn(),
    setEffort: vi.fn(),
  });
  return {
    codex: makeProvider('codex', 'Codex'),
    claude: makeProvider('claude', 'Claude Code'),
    opencode: makeProvider('opencode', 'OpenCode'),
    states,
    invoke: vi.fn(),
    createProjectFolder: vi.fn(),
    closeNoProjectTerminals: vi.fn(async () => {}),
  };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('$lib/stores/terminal', () => ({
  sessions: { subscribe: (fn: (v: unknown[]) => void) => { fn([]); return () => {}; } },
  allProjectSessions: { subscribe: (fn: (v: unknown[]) => void) => { fn([]); return () => {}; } },
  getSessionRoot: () => null,
  getActiveTerminalProjectId: () => null,
  createTerminalSession: vi.fn(async () => 1),
  onSessionExit: vi.fn(),
  updateSessionTitle: vi.fn(),
  getAgentDisplayName: (preset: 'codex' | 'claude' | 'opencode') => h[preset]?.label ?? preset,
  activeSessionId: { subscribe: (fn: (v: unknown) => void) => { fn(null); return () => {}; } },
  setActiveSession: vi.fn(),
  closeNoProjectTerminals: h.closeNoProjectTerminals,
}));
vi.mock('$lib/stores/workspace', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    createProjectFolder: h.createProjectFolder,
    newFolderPromptOpen: writable(false),
  };
});
vi.mock('$lib/stores/interactionMode', () => ({ setInteractionMode: vi.fn() }));
vi.mock('$lib/stores/mcpBridge', () => ({
  ensureMcpConfigs: vi.fn(async () => {}),
  setMcpProjectRoot: vi.fn(async () => {}),
}));
vi.mock('$lib/stores/orchestrator', () => ({ enqueueChatMessage: vi.fn(), loadProjectOrchestratorTasks: vi.fn(async () => {}), stopChatTurn: vi.fn() }));
vi.mock('./mcp-subagents', () => ({ restoreMcpSubagents: vi.fn() }));
vi.mock('./registry', () => ({
  structuredChatProvider: (agent: 'codex' | 'claude' | 'opencode') => h[agent] ?? null,
  sendStructuredChat: (agent: string, id: number, text: string) => (agent === 'codex' ? h.codex : h.claude).send(id, text),
}));

import { get } from '$lib/stores/storeCompat';
import {
  __resetSessionStoreForTests,
  createProjectListChatRecord,
  createStandaloneStructuredRecord,
  findPaneForRecord,
  flushSessionStore,
  listProjectListChatRecords,
  listStandaloneStructuredRecords,
  openChatRecords,
  recordItemsSnapshot,
  structuredSessions,
} from './session-store';
import { writeChatDraft } from './drafts';
import { structuredChatHistory, structuredChatPanes } from '$lib/services/structured-chat/panes';
import { newStandaloneStructuredChat, projectListChat, startStandaloneStructuredChat } from '$lib/stores/chatNavigation';
import {
  __resetStandaloneStructuredForTests,
  busyChatsInFolder,
  chatWorktreeName,
  listChatRowStatus,
  emptyOrNewProjectListChat,
  topProjectListChat,
  createDraftStandaloneStructuredChat,
  createProjectListChat,
  restUntouchedProjectChats,
  moveChatToProject,
  searchProjectListChats,
  searchListChats,
  ensureStandaloneWorkspaceCwd,
  noProjectTerminalFolder,
  removeStandaloneStructuredChat,
  ensureStandaloneRecordStarted,
  selectDraftCheckout,
  promoteStandaloneStructuredChatToProject,
  sendStandaloneStructuredMessage,
  switchStandaloneStructuredAgent,
  virtualPaneForStandaloneRecord,
} from './standalone-structured';

describe('standalone-structured', () => {
  beforeEach(() => {
    __resetSessionStoreForTests();
    __resetStandaloneStructuredForTests();
    h.states.clear();
    vi.clearAllMocks();
    h.invoke.mockImplementation(async (command: string, args: Record<string, string>) => {
      if (command === 'chat_workspace_open') {
        return { id: `ws-${args.workspaceId}`, name: 'Chat', root_path: `C:/Scratch/${args.workspaceId}`, state: { open_files: [], active_file: null, last_modified: '' } };
      }
      if (command === 'chat_workspace_export') return ['notes.md'];
      if (command === 'fs_read_file') throw new Error('Not found');
      return undefined;
    });
    h.createProjectFolder.mockResolvedValue({ id: 'proj-99', name: 'NewApp', root_path: 'C:/Projects/NewApp', state: { open_files: [], active_file: null, last_modified: '' } });
  });

  it('allocates negative virtual pane IDs and resolves scratch workspace cwd lazily', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    const paneId = virtualPaneForStandaloneRecord(rec.id);
    expect(paneId).toBeLessThan(0);

    const cwd = await ensureStandaloneWorkspaceCwd(rec.id);
    expect(cwd).toBe(`C:/Scratch/${rec.id}`);
    expect(get(structuredSessions)[rec.id]).toMatchObject({ cwd, standaloneWorkspaceId: rec.id });
    expect(h.claude.start).not.toHaveBeenCalled();
  });

  it.each(['ready', 'starting'])('moves a %s project agent before delivering the first prompt', async (state) => {
    const rec = createProjectListChatRecord({ projectId: 'repo', cwd: 'C:/repo', provider: 'codex' });
    const warm = ensureStandaloneRecordStarted(rec.id);
    if (state === 'ready') await warm;
    const cwd = 'C:/repo/.spacron/worktrees/report';
    await selectDraftCheckout(rec.id, cwd);
    await sendStandaloneStructuredMessage(rec.id, 'Check the report');
    const pane = await warm;
    expect(h.codex.close).toHaveBeenCalledWith(pane);
    expect(h.codex.start).toHaveBeenLastCalledWith(pane, cwd, expect.anything());
    expect(h.codex.send).toHaveBeenCalledTimes(1);
    expect(get(structuredSessions)[rec.id].cwd).toBe(cwd);
    await expect(selectDraftCheckout(rec.id, 'C:/repo')).rejects.toThrow('Could not switch');
  });

  it('starts a no-project terminal in a folder of its own', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    const opened = () => h.invoke.mock.calls.filter(([command]: any[]) => command === 'chat_workspace_open').length;
    // A chat that has not started yet gets its folder now, and keeps it.
    expect(await noProjectTerminalFolder(rec.id)).toBe(`C:/Scratch/${rec.id}`);
    expect(await noProjectTerminalFolder(rec.id)).toBe(`C:/Scratch/${rec.id}`);
    expect(opened()).toBe(1);
    expect(await noProjectTerminalFolder(null)).toBe('C:/Scratch/no-project-terminal');
  });

  it('takes a deleted chat out of the lists at once, so its replacement never shows beside it', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    const listed = createProjectListChatRecord({ projectId: 'swap', cwd: 'C:/Swap', provider: 'claude' });
    const seen: number[] = [];
    const stop = structuredSessions.subscribe((all) => seen.push(listProjectListChatRecords('swap', all).length));
    const removing = [removeStandaloneStructuredChat(rec.id), removeStandaloneStructuredChat(listed.id)];
    expect(listStandaloneStructuredRecords().some((entry) => entry.id === rec.id)).toBe(false);
    // The deleted chat is blank too, but is never picked as the new one.
    const fresh = emptyOrNewProjectListChat('swap', 'C:/Swap');
    expect(fresh.id).not.toBe(listed.id);
    await Promise.all(removing);
    stop();
    expect(Math.max(...seen)).toBe(1);
    expect(listProjectListChatRecords('swap').map((entry) => entry.id)).toEqual([fresh.id]);
  });

  it('ends the terminals of a chat that is deleted', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    expect(await removeStandaloneStructuredChat(rec.id)).toBe(true);
    expect(h.closeNoProjectTerminals).toHaveBeenCalledWith(rec.id);
  });

  it('updates draft agent lazily before first send, boots on send, and swaps live thereafter', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    await switchStandaloneStructuredAgent(rec.id, 'codex', { model: 'gpt-5', effort: 'high' });
    expect(h.codex.start).not.toHaveBeenCalled();
    expect(recordItemsSnapshot(rec.id)).toEqual([]);
    expect(get(structuredSessions)[rec.id]).toMatchObject({ provider: 'codex', model: 'gpt-5', effort: 'high' });

    await sendStandaloneStructuredMessage(rec.id, 'Build a prototype');
    const paneId = findPaneForRecord(rec.id)!;
    expect(paneId).toBeLessThan(0);
    expect(h.codex.start).toHaveBeenCalledWith(paneId, expect.any(String), expect.objectContaining({ model: 'gpt-5', effort: 'high' }));
    expect(h.codex.send).toHaveBeenCalledWith(paneId, 'Build a prototype');

    await switchStandaloneStructuredAgent(rec.id, 'codex', { model: 'gpt-5-mini', effort: 'low' });
    expect(h.codex.setModel).toHaveBeenCalledWith(paneId, 'gpt-5-mini');
    expect(get(structuredSessions)[rec.id]).toMatchObject({ provider: 'codex', model: 'gpt-5-mini', effort: 'low' });

    await switchStandaloneStructuredAgent(rec.id, 'claude', { model: 'sonnet', effort: 'medium' });
    expect(h.codex.close).toHaveBeenCalledWith(paneId);
    await ensureStandaloneRecordStarted(rec.id);
    expect(h.claude.start).toHaveBeenCalledWith(paneId, expect.any(String), expect.objectContaining({ model: 'sonnet', effort: 'medium' }));
  });

  describe('switching without waiting', () => {
    /** Make the next start of an agent hang until the returned function is called. */
    function holdStart(provider: typeof h.codex) {
      const start = provider.start.getMockImplementation()!;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      provider.start.mockImplementationOnce(async (id: number) => { await gate; await start(id); });
      return release;
    }
    async function liveClaudeChat() {
      const rec = createStandaloneStructuredRecord({ provider: 'claude' });
      await sendStandaloneStructuredMessage(rec.id, 'First');
      return rec;
    }

    it('shows the new agent at once and holds a message until it is ready', async () => {
      const rec = await liveClaudeChat();
      const release = holdStart(h.codex);
      await switchStandaloneStructuredAgent(rec.id, 'codex', { model: 'gpt-5' });
      expect(get(structuredSessions)[rec.id]).toMatchObject({ provider: 'codex', model: 'gpt-5', lifecycle: 'starting' });
      const paneId = findPaneForRecord(rec.id)!;
      expect(get(structuredChatHistory)[paneId].map((item) => item.text)).toContain('First');

      const send = sendStandaloneStructuredMessage(rec.id, 'Second');
      await vi.waitFor(() => expect(h.codex.start).toHaveBeenCalledOnce());
      expect(h.codex.send).not.toHaveBeenCalled();
      release();
      await send;
      expect(h.codex.send).toHaveBeenCalledOnce();
      expect(h.claude.send).toHaveBeenCalledOnce();
    });

    it('starts only the last of several quick picks, from the agent that did the work', async () => {
      const rec = await liveClaudeChat();
      await switchStandaloneStructuredAgent(rec.id, 'codex');
      await switchStandaloneStructuredAgent(rec.id, 'opencode');
      await ensureStandaloneRecordStarted(rec.id);
      expect(h.codex.start).not.toHaveBeenCalled();
      expect(h.opencode.start).toHaveBeenCalledOnce();
      expect(get(structuredSessions)[rec.id]).toMatchObject({ provider: 'opencode', handoverFrom: { agent: 'Claude Code' } });
    });

    it('moves a waiting message to the agent picked while another was starting', async () => {
      const rec = createStandaloneStructuredRecord({ provider: 'claude' });
      const release = holdStart(h.claude);
      const send = sendStandaloneStructuredMessage(rec.id, 'Hello');
      await vi.waitFor(() => expect(h.claude.start).toHaveBeenCalledOnce());
      await switchStandaloneStructuredAgent(rec.id, 'codex');
      expect(get(structuredSessions)[rec.id]?.provider).toBe('codex');
      // An agent that is still starting cannot be closed yet.
      expect(h.claude.close).not.toHaveBeenCalled();
      release();
      await send;
      expect(h.claude.close).toHaveBeenCalledOnce();
      expect(h.claude.send).not.toHaveBeenCalled();
      expect(h.codex.send).toHaveBeenCalledWith(findPaneForRecord(rec.id), 'Hello');
    });

    it('applies a model picked while the same agent is starting', async () => {
      const rec = createStandaloneStructuredRecord({ provider: 'claude' });
      const release = holdStart(h.claude);
      void ensureStandaloneRecordStarted(rec.id);
      await vi.waitFor(() => expect(h.claude.start).toHaveBeenCalledOnce());
      await switchStandaloneStructuredAgent(rec.id, 'claude', { model: 'opus', effort: 'high' });
      expect(get(structuredSessions)[rec.id]).toMatchObject({ model: 'opus', effort: 'high' });
      release();
      const paneId = await ensureStandaloneRecordStarted(rec.id);
      expect(h.claude.start).toHaveBeenCalledOnce();
      expect(h.claude.setModel).toHaveBeenLastCalledWith(paneId, 'opus');
      expect(h.claude.setEffort).toHaveBeenLastCalledWith(paneId, 'high');
    });

    it('recovers when the picked agent fails to start', async () => {
      const rec = await liveClaudeChat();
      h.codex.start.mockRejectedValueOnce(new Error('no codex'));
      await switchStandaloneStructuredAgent(rec.id, 'codex');
      await vi.waitFor(() => expect(get(structuredSessions)[rec.id]?.lifecycle).toBe('failed'));
      await switchStandaloneStructuredAgent(rec.id, 'claude');
      await sendStandaloneStructuredMessage(rec.id, 'Again');
      expect(h.claude.send).toHaveBeenLastCalledWith(findPaneForRecord(rec.id), expect.stringContaining('Again'));
    });
  });

  it('starts a different agent fresh when no pane is running', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    structuredSessions.update((all) => ({ ...all, [rec.id]: { ...all[rec.id], nativeSessionId: 'claude-t' } }));

    await switchStandaloneStructuredAgent(rec.id, 'codex', { model: 'gpt-5' });
    expect(get(structuredSessions)[rec.id]).toMatchObject({ provider: 'codex', model: 'gpt-5', nativeSessionId: null });
  });

  it('reuses a preloaded chat until it has a conversation', async () => {
    const first = startStandaloneStructuredChat();
    await ensureStandaloneRecordStarted(first);
    expect(startStandaloneStructuredChat()).toBe(first);
    await sendStandaloneStructuredMessage(first, 'Hello');
    expect(startStandaloneStructuredChat()).not.toBe(first);
  });

  it('makes another empty chat every time the user asks for a new one', () => {
    const ids = [newStandaloneStructuredChat(), newStandaloneStructuredChat(), newStandaloneStructuredChat()];
    expect(new Set(ids).size).toBe(3);
  });

  it('starts another chat when the empty one holds an unsent message or was settled', () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) } });
    try {
      const typed = startStandaloneStructuredChat();
      writeChatDraft(typed, { text: 'not sent yet', attachments: [] });
      const settled = startStandaloneStructuredChat();
      expect(settled).not.toBe(typed);
      structuredSessions.update((all) => ({ ...all, [settled]: { ...all[settled], settledAt: Date.now() } }));
      expect([typed, settled]).not.toContain(startStandaloneStructuredChat());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('starts on open and shares that startup with a first prompt sent while loading', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    const startup = ensureStandaloneRecordStarted(rec.id);
    const joined = ensureStandaloneRecordStarted(rec.id);

    const send = sendStandaloneStructuredMessage(rec.id, 'Hello');
    const paneId = await startup;
    expect(await joined).toBe(paneId);
    await send;
    expect(h.claude.start).toHaveBeenCalledTimes(1);
    expect(h.claude.send).toHaveBeenCalledWith(paneId, 'Hello');
  });

  it('keeps pinned and unpinned standalone history beyond the first fifty chats', () => {
    const old = createStandaloneStructuredRecord({ provider: 'claude', pinned: true, createdAt: 1, updatedAt: 1 });
    for (let i = 0; i < 55; i += 1) createStandaloneStructuredRecord({ provider: 'claude' });
    const stored = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) } });
    flushSessionStore();
    vi.unstubAllGlobals();
    const saved = JSON.parse(stored.get('spacron_structured_sessions') ?? '{}');
    expect(Object.keys(saved)).toHaveLength(56);
    expect(saved[old.id]).toBeTruthy();
  });

  it('starts a new no-project chat with full access by default', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    expect(rec.access).toBe('full-access');
    await sendStandaloneStructuredMessage(rec.id, 'Hello');
    expect(h.claude.start).toHaveBeenCalledWith(expect.any(Number), expect.any(String), expect.objectContaining({ access: 'full-access' }));
  });

  it('promotes a standalone structured chat to a project with exported files and brief', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude', title: 'Planner' });
    await sendStandaloneStructuredMessage(rec.id, 'Outline API design');

    const project = await promoteStandaloneStructuredChatToProject(rec.id, 'C:/Projects', 'NewApp');
    expect(h.closeNoProjectTerminals).toHaveBeenCalledWith(rec.id);
    expect(project.id).toBe('proj-99');
    expect(h.invoke).toHaveBeenCalledWith('chat_workspace_export', { workspaceId: rec.id, projectId: 'proj-99' });
    expect(h.invoke).toHaveBeenCalledWith('fs_write_file_checked', expect.objectContaining({
      path: 'C:/Projects/NewApp/PROJECT_BRIEF.md',
    }));
    expect(get(structuredSessions)[rec.id]).toMatchObject({
      standalone: false,
      listChat: true,
      projectId: 'proj-99',
      cwd: 'C:/Projects/NewApp',
      seedContext: true,
    });
    expect(openChatRecords('proj-99')).toEqual([]);
  });
});

describe('project list chats', () => {
  beforeEach(() => {
    __resetSessionStoreForTests();
    __resetStandaloneStructuredForTests();
    h.states.clear();
    vi.clearAllMocks();
    h.invoke.mockResolvedValue(undefined);
  });

  it('starts a new chat with the model its project used last, per project', () => {
    createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude', model: 'opus', effort: 'high' });
    createProjectListChatRecord({ projectId: 'proj-2', cwd: 'C:/Projects/Other', provider: 'claude', model: 'haiku' });
    const next = createProjectListChat('proj-1', 'C:/Projects/App');
    expect(next.model).toBe('opus');
    expect(next.effort).toBe('high');
  });

  it('starts a chat in a new project, or in none, on the model last used with that agent', () => {
    expect(createProjectListChat('proj-1', 'C:/Projects/App')).toMatchObject({ model: null, effort: null });
    createProjectListChatRecord({ projectId: 'proj-2', cwd: 'C:/Projects/Other', provider: 'claude', model: 'opus', effort: 'high' });
    expect(createProjectListChat('proj-3', 'C:/Projects/New')).toMatchObject({ provider: 'claude', model: 'opus', effort: 'high' });
    expect(createDraftStandaloneStructuredChat()).toMatchObject({ provider: 'claude', model: 'opus', effort: 'high' });
    // A caller that names the agent keeps that agent's own default.
    expect(createDraftStandaloneStructuredChat({ provider: 'claude' }).model).toBeNull();
  });

  it('assigns an Arena competitor its own browser on startup', async () => {
    const rec = createProjectListChatRecord({ arena: true, projectId: 'arena', cwd: '/arena/1', provider: 'claude' });
    await sendStandaloneStructuredMessage(rec.id, 'Check the site');
    expect(h.claude.start).toHaveBeenCalledWith(expect.any(Number), '/arena/1', expect.objectContaining({
      standaloneBrowser: { ownerId: rec.id, arena: true, label: 'Arena' },
    }));
  });

  it('runs in the project folder on a virtual pane, never in a scratch workspace', async () => {
    const rec = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    expect(rec).toMatchObject({ listChat: true, standalone: false, projectId: 'proj-1', cwd: 'C:/Projects/App' });

    await sendStandaloneStructuredMessage(rec.id, 'Add a login page');
    const paneId = findPaneForRecord(rec.id)!;
    expect(paneId).toBeLessThan(0);
    expect(h.claude.start).toHaveBeenCalledWith(paneId, 'C:/Projects/App', expect.anything());
    expect(h.invoke).not.toHaveBeenCalledWith('chat_workspace_open', expect.anything());
    expect(get(structuredSessions)[rec.id]?.cwd).toBe('C:/Projects/App');
    expect(get(structuredSessions)[rec.id]?.standaloneWorkspaceId).toBeFalsy();
  });

  it('keeps several chats with the same agent in one project, and out of the grid restore', () => {
    const a = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    const b = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    createProjectListChatRecord({ projectId: 'proj-2', cwd: 'C:/Projects/Other', provider: 'claude' });

    expect(listProjectListChatRecords('proj-1').map((record) => record.id).sort()).toEqual([a.id, b.id].sort());
    expect(openChatRecords('proj-1')).toEqual([]);
  });

  it('switches agent mid-chat and hands the conversation to the new one', async () => {
    const rec = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    await sendStandaloneStructuredMessage(rec.id, 'Plan the login page');
    const paneId = findPaneForRecord(rec.id)!;

    await switchStandaloneStructuredAgent(rec.id, 'codex', { model: 'gpt-5' });
    await ensureStandaloneRecordStarted(rec.id);
    expect(h.claude.close).toHaveBeenCalledWith(paneId);
    expect(h.codex.start).toHaveBeenCalledWith(paneId, 'C:/Projects/App', expect.objectContaining({ model: 'gpt-5' }));
    expect(get(structuredSessions)[rec.id]).toMatchObject({ provider: 'codex', listChat: true, seedContext: true });

    await switchStandaloneStructuredAgent(rec.id, 'opencode', { model: 'default' });
    expect(get(structuredSessions)[rec.id].previousAgentCommands).toEqual(['codex', 'claude']);
    const switches = recordItemsSnapshot(rec.id).flatMap((item) => item.agentSwitch ? [item.agentSwitch] : []);
    expect(switches).toEqual([
      {
        from: { command: 'claude', name: 'Claude Code' },
        to: { command: 'codex', name: 'Codex' },
        model: 'gpt-5',
        carriesContext: true,
      },
      {
        from: { command: 'codex', name: 'Codex' },
        to: { command: 'opencode', name: 'OpenCode' },
        fromModel: 'gpt-5',
        carriesContext: true,
      },
    ]);
    await switchStandaloneStructuredAgent(rec.id, 'claude');
    expect(get(structuredSessions)[rec.id].previousAgentCommands).toEqual(['opencode', 'codex']);
  });

  it('names a chat worktree after the time it was made', () => {
    expect(chatWorktreeName(new Date(2026, 11, 10, 9, 5, 7))).toBe('chat-1210-090507');
  });

  it('flags another chat working in the same folder, but not one in a worktree', async () => {
    const a = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    const b = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'c:\\Projects\\App\\', provider: 'claude' });
    const c = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App/.spacron/trees/chat-1', provider: 'claude' });
    for (const rec of [a, b, c]) await sendStandaloneStructuredMessage(rec.id, 'Go');
    structuredSessions.update((all) => ({
      ...all,
      [b.id]: { ...all[b.id], lifecycle: 'working' },
      [c.id]: { ...all[c.id], lifecycle: 'working' },
    }));
    expect(busyChatsInFolder(a.id).map((rec) => rec.id)).toEqual([b.id]);
    expect(busyChatsInFolder(c.id)).toEqual([]);
  });

  it('keeps a worktree chat in its worktree when it switches agent', async () => {
    const tree = 'C:/Projects/App/.spacron/trees/chat-1';
    const rec = createProjectListChatRecord({ projectId: 'proj-1', cwd: tree, provider: 'claude' });
    await sendStandaloneStructuredMessage(rec.id, 'Start');
    await switchStandaloneStructuredAgent(rec.id, 'codex');
    await ensureStandaloneRecordStarted(rec.id);
    expect(h.codex.start).toHaveBeenCalledWith(findPaneForRecord(rec.id), tree, expect.anything());
    expect(get(structuredSessions)[rec.id]?.cwd).toBe(tree);
  });
});

describe('project chat row status', () => {
  it('puts the most urgent state first', () => {
    expect(listChatRowStatus({ lifecycle: 'working', bound: true, phase: 'blocked' })).toEqual({ kind: 'needs-input' });
    expect(listChatRowStatus({ lifecycle: 'working', bound: true, phase: 'working', unread: true })).toEqual({ kind: 'working' });
    expect(listChatRowStatus({ lifecycle: 'ready', bound: true, phase: 'failed' })).toEqual({ kind: 'failed' });
    expect(listChatRowStatus({ lifecycle: 'ready', bound: true, phase: 'finished', unread: true })).toEqual({ kind: 'unread' });
    expect(listChatRowStatus({ lifecycle: 'detached', bound: false, continueAt: 5 })).toEqual({ kind: 'waiting', at: 5 });
    // After a restart no agent runs, but the question is still open.
    expect(listChatRowStatus({ lifecycle: 'detached', bound: false, unread: true, awaitingAnswer: true })).toEqual({ kind: 'needs-input' });
  });

  it('never calls a chat with no running agent working', () => {
    expect(listChatRowStatus({ lifecycle: 'working', bound: false })).toBeNull();
    expect(listChatRowStatus({ lifecycle: 'failed', bound: false })).toEqual({ kind: 'failed' });
  });
});

describe('moving and searching project chats', () => {
  const other = { id: 'proj-2', name: 'Other', root_path: 'C:/Projects/Other' };

  beforeEach(() => {
    __resetSessionStoreForTests();
    __resetStandaloneStructuredForTests();
    h.states.clear();
    vi.clearAllMocks();
    h.invoke.mockResolvedValue(undefined);
  });

  it('moves a standalone chat into a project and starts its next agent there', async () => {
    h.invoke.mockImplementation(async (command: string, args: Record<string, string>) => (command === 'chat_workspace_open'
      ? { id: `ws-${args.workspaceId}`, name: 'Chat', root_path: `C:/Scratch/${args.workspaceId}`, state: { open_files: [], active_file: null, last_modified: '' } }
      : undefined));
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    await sendStandaloneStructuredMessage(rec.id, 'Plan the login page');
    const oldPane = findPaneForRecord(rec.id)!;

    expect(await moveChatToProject(rec.id, other)).toBeNull();
    expect(h.claude.close).toHaveBeenCalledWith(oldPane);
    expect(listProjectListChatRecords('proj-2').map((r) => r.id)).toContain(rec.id);

    await sendStandaloneStructuredMessage(rec.id, 'Carry on');
    expect(h.claude.start).toHaveBeenLastCalledWith(findPaneForRecord(rec.id), 'C:/Projects/Other', expect.anything());
  });

  it('moves a standalone chat into a project as a list chat', async () => {
    const rec = createStandaloneStructuredRecord({ provider: 'claude' });
    expect(await moveChatToProject(rec.id, other)).toBeNull();
    expect(get(structuredSessions)[rec.id]).toMatchObject({ standalone: false, listChat: true, projectId: 'proj-2', cwd: 'C:/Projects/Other' });
    expect(get(structuredSessions)[rec.id]?.standaloneWorkspaceId).toBeFalsy();
  });

  it('moves project chats between projects, and refuses side chats', async () => {
    const rec = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    expect(await moveChatToProject(rec.id, other)).toBeNull();
    expect(listProjectListChatRecords('proj-1')).not.toContainEqual(expect.objectContaining({ id: rec.id }));
    expect(get(structuredSessions)[rec.id]).toMatchObject({ projectId: 'proj-2', cwd: other.root_path });
    expect(await moveChatToProject(rec.id, other)).toMatch(/already/);
    structuredSessions.update(all => ({ ...all, [rec.id]: { ...all[rec.id], hidden: true } }));
    expect(listProjectListChatRecords('proj-2').map(r => r.id)).not.toContain(rec.id);
    const side = createStandaloneStructuredRecord({ provider: 'claude' });
    structuredSessions.update((all) => ({ ...all, [side.id]: { ...all[side.id], side: true } }));
    expect(await moveChatToProject(side.id, other)).toMatch(/Only standalone or project chats/);
  });

  it('records the machine and its own sign-in when the folder is on another computer', async () => {
    const rec = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    const box = { id: 'remote:s1', name: 'App', root_path: '/ws/app' };
    const to = { machine: { id: 's1', name: 'Box' }, accountId: null, accountLabel: null, notice: 'Moved to Box' };
    expect(await moveChatToProject(rec.id, box, to)).toBeNull();
    expect(get(structuredSessions)[rec.id]).toMatchObject({ projectId: 'remote:s1', cwd: '/ws/app', machine: { id: 's1', name: 'Box' }, accountId: null });
  });

  it('finds chats by title or message text, with the text around the match', () => {
    const a = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    const b = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    createProjectListChatRecord({ projectId: 'proj-2', cwd: 'C:/Projects/Other', provider: 'claude' });
    structuredSessions.update((all) => ({ ...all, [a.id]: { ...all[a.id], title: 'Login page' } }));
    const items: Record<string, any[]> = {
      [a.id]: [],
      [b.id]: [
        { id: '1', kind: 'tool', text: 'login in a tool call is ignored' },
        { id: '2', kind: 'assistant', text: 'The   LOGIN form now checks the password length.' },
      ],
    };
    const found = searchProjectListChats('proj-1', 'login', get(structuredSessions), (id) => items[id] ?? []);
    expect(found.map((m) => m.record.id).sort()).toEqual([a.id, b.id].sort());
    expect(found.find((m) => m.record.id === a.id)?.snippet).toBeNull();
    expect(found.find((m) => m.record.id === b.id)?.snippet).toBe('The LOGIN form now checks the password length.');
    expect(searchProjectListChats('proj-1', '   ')).toEqual([]);
    const solo = createStandaloneStructuredRecord({ provider: 'claude' });
    items[solo.id] = [{ id: '3', kind: 'user', text: 'Login fails' }];
    expect(searchListChats([solo, b], 'LOGIN', id => items[id]).map(m => m.record.id)).toEqual([solo.id, b.id]);
  });
});

describe('the chat a project opens on', () => {
  beforeEach(() => {
    h.states.clear();
    __resetSessionStoreForTests();
    __resetStandaloneStructuredForTests();
    vi.clearAllMocks();
  });

  it('reuses an untouched chat in the project folder, else makes one', async () => {
    const first = emptyOrNewProjectListChat('proj-1', 'C:/Projects/App');
    expect(first).toMatchObject({ listChat: true, projectId: 'proj-1', cwd: 'C:/Projects/App' });
    expect(emptyOrNewProjectListChat('proj-1', 'c:\\Projects\\App\\').id).toBe(first.id);

    // A worktree chat is not the project folder's chat.
    const tree = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App/.spacron/trees/t1', provider: 'claude' });
    expect(emptyOrNewProjectListChat('proj-1', 'C:/Projects/App').id).not.toBe(tree.id);

    // Once it has a conversation, a new chat is made.
    await sendStandaloneStructuredMessage(first.id, 'Hello');
    structuredSessions.update((all) => ({ ...all, [first.id]: { ...all[first.id], title: 'Hello' } }));
    expect(emptyOrNewProjectListChat('proj-1', 'C:/Projects/App').id).not.toBe(first.id);
  });
});

describe('the chat a project opens on', () => {
  beforeEach(() => {
    h.states.clear();
    __resetSessionStoreForTests();
    __resetStandaloneStructuredForTests();
  });

  it('is the top chat in the project folder, else a worktree chat, else none', () => {
    expect(topProjectListChat('proj-1', 'C:/Projects/App')).toBeNull();
    const tree = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App/.spacron/trees/t1', provider: 'claude' });
    expect(topProjectListChat('proj-1', 'C:/Projects/App')?.id).toBe(tree.id);
    const main = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    expect(topProjectListChat('proj-1', 'c:\\Projects\\App')?.id).toBe(main.id);
  });

  it('never brings back a settled, snoozed or idle-settled chat', () => {
    const chat = createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' });
    const set = (patch: object) => structuredSessions.update((all) => ({ ...all, [chat.id]: { ...chat, ...patch } }));
    const month = 30 * 86_400_000;
    for (const patch of [
      { settledAt: Date.now() },
      { settledAt: Date.now(), pinned: true },
      { snoozedUntil: Date.now() + month },
      { updatedAt: Date.now() - month },
    ]) {
      set(patch);
      expect(topProjectListChat('proj-1', 'C:/Projects/App')).toBeNull();
      expect(emptyOrNewProjectListChat('proj-1', 'C:/Projects/App').id).not.toBe(chat.id);
      // It is still settled, untouched.
      expect(get(structuredSessions)[chat.id]).toMatchObject(patch);
      structuredSessions.set({});
    }
    // An old pinned chat is not settled.
    set({ pinned: true, updatedAt: Date.now() - month });
    expect(topProjectListChat('proj-1', 'C:/Projects/App')?.id).toBe(chat.id);
  });

  it('makes another blank thread when the one there holds an unsent message', () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) } });
    try {
      const first = emptyOrNewProjectListChat('proj-1', 'C:/Projects/App');
      writeChatDraft(first.id, { text: 'half a thought', attachments: [] });
      const second = emptyOrNewProjectListChat('proj-1', 'C:/Projects/App');
      expect(second.id).not.toBe(first.id);
      expect(emptyOrNewProjectListChat('proj-1', 'C:/Projects/App').id).toBe(second.id);
      // "New chat" adds one even beside a blank thread.
      expect(createProjectListChat('proj-1', 'C:/Projects/App').id).not.toBe(second.id);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stops the agent of an unused thread, but not of the one showing or a used one', async () => {
    // Pane numbers start over in each test, so forget the panes of earlier ones.
    structuredChatPanes.set({});
    const [unused, showing, used] = [1, 2, 3].map(() =>
      createProjectListChatRecord({ projectId: 'proj-1', cwd: 'C:/Projects/App', provider: 'claude' }));
    for (const chat of [unused, showing]) await ensureStandaloneRecordStarted(chat.id);
    await sendStandaloneStructuredMessage(used.id, 'Hello');
    projectListChat.set({ projectId: 'proj-1', recordId: showing.id });
    for (const chat of [unused, showing, used]) expect(findPaneForRecord(chat.id)).not.toBeNull();
    await restUntouchedProjectChats();
    expect(findPaneForRecord(unused.id)).toBeNull();
    expect(findPaneForRecord(showing.id)).not.toBeNull();
    expect(findPaneForRecord(used.id)).not.toBeNull();
    // The thread stays, and its agent starts again when it is opened.
    expect(get(structuredSessions)[unused.id]).toBeDefined();
    await ensureStandaloneRecordStarted(unused.id);
    expect(findPaneForRecord(unused.id)).not.toBeNull();
    projectListChat.set(null);
  });
});
