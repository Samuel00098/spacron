import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const makeStore = <T,>(initial: T) => {
    let value = initial;
    const subs = new Set<(v: T) => void>();
    return {
      subscribe(fn: (v: T) => void) {
        fn(value);
        subs.add(fn);
        return () => subs.delete(fn);
      },
      set(next: T) {
        value = next;
        subs.forEach((fn) => fn(value));
      },
      update(fn: (v: T) => T) {
        value = fn(value);
        subs.forEach((cb) => cb(value));
      },
    };
  };

  return {
    projectsStore: makeStore(new Map([
      ['proj-1', { id: 'proj-1', name: 'Spacron', root_path: '/work/spacron' }],
      ['proj-2', { id: 'proj-2', name: 'Website', root_path: '/work/website' }],
    ])),
    activeProjectStore: makeStore<{ id: string; name: string; root_path: string } | null>({
      id: 'proj-1',
      name: 'Spacron',
      root_path: '/work/spacron',
    }),
    switchToProjectMock: vi.fn(),
    openProjectByPathMock: vi.fn(),
    arenaOpenStore: makeStore(false),
    botsOpenStore: makeStore(false),
    showProjectListChatMock: vi.fn(),
    showStandaloneStructuredChatMock: vi.fn(),
    selectedArenaRunStore: makeStore<string | null>(null),
    arenaHistoryStore: makeStore<Array<Record<string, unknown>>>([]),
    startArenaRunMock: vi.fn(),
    openBotsMock: vi.fn(),
    queueBotDraftMock: vi.fn(),
    botsStore: makeStore([
      { id: 'bot-1', name: 'Researcher', boxId: 'local', instructions: 'Research things' },
    ]),
    structuredSessionsStore: makeStore<Record<string, Record<string, unknown>>>({
      'thread-1': {
        id: 'thread-1',
        title: 'Fix login bug',
        projectId: 'proj-1',
        cwd: '/work/spacron',
        provider: 'claude',
        lifecycle: 'idle',
        updatedAt: 200,
        listChat: true,
      },
      'thread-2': {
        id: 'thread-2',
        title: 'Landing copy',
        projectId: 'proj-2',
        cwd: '/work/website',
        provider: 'codex',
        lifecycle: 'idle',
        updatedAt: 100,
        listChat: true,
      },
    }),
    createProjectListChatRecordMock: vi.fn(() => ({
      id: 'thread-new',
      title: '',
      projectId: 'proj-1',
      cwd: '/work/spacron',
      provider: 'claude',
      lifecycle: 'idle',
      updatedAt: 300,
      listChat: true,
    })),
    sendStandaloneStructuredMessageMock: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('$lib/stores/workspace', () => ({
  projects: mocks.projectsStore,
  activeProject: mocks.activeProjectStore,
  switchToProject: mocks.switchToProjectMock,
  openProjectByPath: mocks.openProjectByPathMock,
}));

vi.mock('$lib/stores/arenaOpen', () => ({
  arenaOpen: mocks.arenaOpenStore,
  botsOpen: mocks.botsOpenStore,
}));

vi.mock('$lib/stores/chatNavigation', () => ({
  showProjectListChat: mocks.showProjectListChatMock,
  showStandaloneStructuredChat: mocks.showStandaloneStructuredChatMock,
}));

vi.mock('$lib/stores/agentArena', () => ({
  arenaHistory: mocks.arenaHistoryStore,
  preloadArenaHistory: vi.fn().mockResolvedValue(undefined),
  selectedArenaRun: mocks.selectedArenaRunStore,
  startArenaRun: mocks.startArenaRunMock,
}));

vi.mock('$lib/services/bots/bots', () => ({
  bots: mocks.botsStore,
  visibleBots: (list: unknown[]) => list,
  openBots: mocks.openBotsMock,
  queueBotDraft: mocks.queueBotDraftMock,
}));

vi.mock('$lib/services/structured-chat/session-store', () => ({
  structuredSessions: mocks.structuredSessionsStore,
  createProjectListChatRecord: mocks.createProjectListChatRecordMock,
  findPaneForRecord: () => null,
  recordItemsSnapshot: (id: string) =>
    id === 'thread-1'
      ? [
          { id: '1', kind: 'user', text: 'Check the OAuth redirect' },
          { id: '2', kind: 'assistant', text: 'Found the mismatch in callback URL.' },
        ]
      : [],
}));

vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  sendStandaloneStructuredMessage: mocks.sendStandaloneStructuredMessageMock,
}));

vi.mock('$lib/services/structured-chat/terminal-threads', () => ({
  resolveReferencedTerminalThreads: vi.fn().mockResolvedValue(new Map()),
}));

vi.mock('$lib/services/structured-chat/agent-catalog', () => ({
  getStructuredAgentEntries: () => [
    { agent: 'claude', command: 'claude', name: 'Claude Code', installed: true },
    { agent: 'codex', command: 'codex', name: 'Codex', installed: true },
    { agent: 'agy', command: 'agy', name: 'Antigravity', installed: true },
    { agent: 'gemini', command: 'gemini', name: 'Gemini CLI', installed: false },
  ],
  pickDefaultStructuredAgent: () => 'claude',
  loadStructuredAgentModels: vi.fn().mockResolvedValue([]),
  resolveStructuredAgentModels: (agent: string) =>
    agent === 'claude'
      ? [{ id: 'claude-sonnet', label: 'Sonnet', isDefault: true, supported: true }]
      : agent === 'agy'
        ? [
            { id: 'gemini-4-helium', label: 'Gemini Helium', isDefault: false, supported: true, reasoningEfforts: ['low', 'medium', 'high'] },
            { id: 'gemini-4-neon', label: 'Gemini Neon', isDefault: true, supported: true, reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] },
          ]
        : [{ id: 'gpt-5', label: 'GPT-5', isDefault: true, supported: true }],
}));

vi.mock('$lib/services/structured-chat/panes', () => ({
  structuredChatAgentFor: (cmd: string) => (cmd === 'claude' || cmd === 'codex' ? cmd : null),
}));

import { handleMcpAppAction, openSpacronLink } from './mcp-app-actions';

describe('mcp-app-actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.arenaOpenStore.set(false);
    mocks.botsOpenStore.set(false);
    mocks.selectedArenaRunStore.set(null);
  });

  it('lists projects and threads across projects and reads thread messages', async () => {
    const projs = await handleMcpAppAction('list_projects') as Array<Record<string, unknown>>;
    expect(projs).toHaveLength(2);
    expect(projs[0]).toMatchObject({ id: 'proj-1', name: 'Spacron', active: true, threadCount: 1 });

    const threads = await handleMcpAppAction('list_project_threads', { project: 'Spacron' }) as Array<Record<string, unknown>>;
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({ id: 'thread-1', title: 'Fix login bug', link: 'spacron-thread://thread-1' });

    const transcript = await handleMcpAppAction('read_project_thread', { thread: 'spacron-thread://thread-1' }) as {
      messages: Array<{ role: string; text: string }>;
    };
    expect(transcript.messages).toEqual([
      { role: 'user', text: 'Check the OAuth redirect' },
      { role: 'assistant', text: 'Found the mismatch in callback URL.' },
    ]);
  });

  it('opens a project thread and tasks a new thread in a project', async () => {
    mocks.botsOpenStore.set(true);
    await handleMcpAppAction('open_project_thread', { thread: 'Fix login bug' });
    expect(mocks.switchToProjectMock).toHaveBeenCalledWith('proj-1');
    expect(mocks.showProjectListChatMock).toHaveBeenCalledWith('proj-1', 'thread-1');

    const res = await handleMcpAppAction('task_project_thread', {
      project: 'Spacron',
      message: 'Add dark mode toggle',
      agent: 'claude',
    }) as Record<string, unknown>;
    expect(mocks.createProjectListChatRecordMock).toHaveBeenCalledWith({
      provider: 'claude',
      projectId: 'proj-1',
      cwd: '/work/spacron',
    });
    expect(mocks.sendStandaloneStructuredMessageMock).toHaveBeenCalledWith('thread-new', 'Add dark mode toggle');
    expect(res).toMatchObject({ started: true, created: true, threadId: 'thread-new' });
  });

  it('opens a bot with an optional draft', async () => {
    const res = await handleMcpAppAction('open_bot', { bot: 'Researcher', draft: 'Summarize PR #42' });
    expect(mocks.queueBotDraftMock).toHaveBeenCalledWith('bot-1', 'Summarize PR #42');
    expect(mocks.openBotsMock).toHaveBeenCalledWith('bot-1');
    expect(res).toMatchObject({ opened: true, botId: 'bot-1', draftQueued: true });
  });

  it('starts an Agent Arena duel and opens the Arena view', async () => {
    mocks.startArenaRunMock.mockResolvedValue({
      run: {
        id: 'arena-99',
        matchName: 'Landing Page Duel',
        task: 'Build a pricing page',
        competitors: [
          { name: 'Claude Code', command: 'claude', model: 'claude-sonnet' },
          { name: 'Codex', command: 'codex', model: 'gpt-5' },
        ],
      },
    });
    const res = await handleMcpAppAction('start_arena_duel', {
      task: 'Build a pricing page',
      agents: [{ command: 'claude' }, { command: 'codex' }],
      match_name: 'Landing Page Duel',
    }) as Record<string, unknown>;
    expect(mocks.startArenaRunMock).toHaveBeenCalledWith(
      '',
      null,
      expect.objectContaining({
        task: 'Build a pricing page',
        confirmed: true,
        placement: 'empty',
        matchName: 'Landing Page Duel',
        agents: [
          { command: 'claude', name: 'Claude Code', model: 'claude-sonnet' },
          { command: 'codex', name: 'Codex', model: 'gpt-5' },
        ],
      }),
    );
    expect(res).toMatchObject({ started: true, runId: 'arena-99', link: 'spacron-arena://arena-99' });
  });

  it('resolves model labels and reasoning efforts for same-agent Arena duels (e.g. Gemini Helium medium vs Gemini Neon high)', async () => {
    mocks.startArenaRunMock.mockResolvedValue({
      run: {
        id: 'arena-gemini',
        matchName: 'Helium vs Neon',
        task: 'Build a dashboard',
        competitors: [
          { name: 'Antigravity', command: 'agy', model: 'gemini-4-helium', effort: 'medium' },
          { name: 'Antigravity', command: 'agy', model: 'gemini-4-neon', effort: 'high' },
        ],
      },
    });
    const res = await handleMcpAppAction('start_arena_duel', {
      task: 'Build a dashboard',
      agents: [
        { command: 'agy', model: 'Gemini Helium', effort: 'Medium' },
        { command: 'agy', model: 'Gemini Neon (High)' },
      ],
      match_name: 'Helium vs Neon',
    }) as Record<string, unknown>;
    expect(mocks.startArenaRunMock).toHaveBeenCalledWith(
      '',
      null,
      expect.objectContaining({
        agents: [
          { command: 'agy', name: 'Antigravity', model: 'gemini-4-helium', effort: 'medium' },
          { command: 'agy', name: 'Antigravity', model: 'gemini-4-neon', effort: 'high' },
        ],
      }),
    );
    expect(res).toMatchObject({ started: true, runId: 'arena-gemini' });
  });

  it('handles spacron deep links for threads, bots, projects, and arena', async () => {
    expect(await openSpacronLink('spacron-bot://bot-1')).toBe(true);
    expect(mocks.openBotsMock).toHaveBeenCalledWith('bot-1');
    expect(await openSpacronLink('spacron-arena://arena-99')).toBe(true);
    expect(await openSpacronLink('https://example.com')).toBe(false);
  });
});
