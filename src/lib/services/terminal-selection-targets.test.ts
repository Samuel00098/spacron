import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import {
  activeSessionId,
  allProjectSessions,
  devActiveSessionId,
  devSessions,
  sessions,
  terminalChatInputRequest,
  terminalInputRequest,
  type TerminalSessionInfo,
} from '$lib/stores/terminal';
import { activeProjectId } from '$lib/stores/workspace';
import { structuredChatPanes } from '$lib/services/structured-chat/panes';
import { sideChats } from '$lib/services/structured-chat/side-chats';

vi.mock('$lib/stores/layoutControl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/stores/layoutControl')>();
  return {
    ...actual,
    requestRoomControl: vi.fn(),
  };
});

vi.mock('$lib/services/terminal-chat', () => ({
  isTerminalChatView: vi.fn(() => false),
}));

vi.mock('$lib/services/structured-chat/session-store', () => ({
  recordForPane: vi.fn(() => null),
}));

import { requestRoomControl } from '$lib/stores/layoutControl';
import { recordForPane } from '$lib/services/structured-chat/session-store';
import {
  formatSelectionForComposer,
  getOpenTerminalSelectionTargets,
  sendSelectionToAgentComposer,
} from './terminal-selection-targets';

function makeSession(overrides: Partial<TerminalSessionInfo>): TerminalSessionInfo {
  return {
    id: 1,
    projectId: 'proj-1',
    title: 'Terminal',
    cwd: '/repo',
    isRunning: true,
    lastActivatedAt: 100,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sessions.set([]);
  devSessions.set([]);
  allProjectSessions.set([]);
  activeSessionId.set(null);
  devActiveSessionId.set(null);
  activeProjectId.set('proj-1');
  structuredChatPanes.set({});
  sideChats.set({ list: [], show: null });
  terminalChatInputRequest.set(null);
  terminalInputRequest.set(null);
});

describe('getOpenTerminalSelectionTargets', () => {
  it('lists only currently open agents in the active project and excludes historical standalone chats & other projects', () => {
    const openCodex = makeSession({ id: 10, agentPreset: 'codex', lastActivatedAt: 300 });
    const openClaude = makeSession({ id: 11, agentPreset: 'claude', lastActivatedAt: 200 });
    const plainShell = makeSession({ id: 12, title: 'PowerShell', lastActivatedAt: 400 });
    const stoppedAgent = makeSession({ id: 13, agentPreset: 'codex', isRunning: false });
    const otherProjectAgent = makeSession({ id: 99, agentPreset: 'claude', lastActivatedAt: 999 });

    sessions.set([openCodex, openClaude, plainShell, stoppedAgent]);
    allProjectSessions.set([openCodex, openClaude, plainShell, stoppedAgent, otherProjectAgent]);
    // Simulate historical standalone structured chats with negative IDs (not open in the project)
    structuredChatPanes.set({
      10: 'codex',
      [-1]: 'codex',
      [-2]: 'claude',
      [-3]: 'antigravity',
    });

    const targets = getOpenTerminalSelectionTargets(12);
    expect(targets.map((t) => ({ id: t.id, label: t.label, view: t.view }))).toEqual([
      { id: 10, label: 'Codex', view: 'Chat' },
      { id: 11, label: 'Claude Code', view: 'Terminal' },
    ]);
  });

  it('excludes the source terminal itself and disambiguates duplicate untitled agents', () => {
    sessions.set([
      makeSession({ id: 1, agentPreset: 'codex', lastActivatedAt: 300 }),
      makeSession({ id: 2, agentPreset: 'codex', lastActivatedAt: 200 }),
      makeSession({ id: 3, agentPreset: 'claude', lastActivatedAt: 100 }),
    ]);
    structuredChatPanes.set({ 1: 'codex', 2: 'codex' });

    const targets = getOpenTerminalSelectionTargets(3);
    expect(targets.map((t) => ({ id: t.id, label: t.label }))).toEqual([
      { id: 1, label: 'Codex #1' },
      { id: 2, label: 'Codex #2' },
    ]);
  });

  it('includes open side chats for the active project with their title', () => {
    sessions.set([makeSession({ id: 10, agentPreset: 'codex', lastActivatedAt: 200 })]);
    structuredChatPanes.set({ 10: 'codex', [-5]: 'claude' });
    sideChats.set({
      list: [
        { paneId: -5, parentPaneId: 10, projectId: 'proj-1' },
        { paneId: -6, parentPaneId: 99, projectId: 'other-proj' },
      ],
      show: null,
    });
    vi.mocked(recordForPane).mockImplementation((id) =>
      id === -5 ? ({ id: 'ss_1', title: 'Fix build' } as any) : null,
    );

    const targets = getOpenTerminalSelectionTargets();
    expect(targets.map((t) => ({ id: t.id, label: t.label, isSideChat: t.isSideChat }))).toEqual([
      { id: 10, label: 'Codex', isSideChat: false },
      { id: -5, label: 'Claude Code · Fix build', isSideChat: true },
    ]);
  });
});

describe('sendSelectionToAgentComposer', () => {
  it('focuses a Chat agent and sends formatted text into its composer without submitting', () => {
    sessions.set([makeSession({ id: 10, agentPreset: 'codex' })]);
    structuredChatPanes.set({ 10: 'codex' });

    const sent = sendSelectionToAgentComposer(10, 'Error: boom\n  at app.ts:12\n');
    expect(sent?.id).toBe(10);
    expect(get(activeSessionId)).toBe(10);
    expect(requestRoomControl).toHaveBeenCalledWith('focus', 'agent:10');
    expect(get(terminalChatInputRequest)).toEqual({
      sessionId: 10,
      text: '```\nError: boom\n  at app.ts:12\n```',
      image: null,
    });
    expect(get(terminalInputRequest)).toBeNull();
  });

  it('focuses a Terminal agent and pastes plain text into its terminal composer', () => {
    sessions.set([makeSession({ id: 11, agentPreset: 'claude' })]);

    const sent = sendSelectionToAgentComposer(11, '  vite build failed  ');
    expect(sent?.id).toBe(11);
    expect(get(activeSessionId)).toBe(11);
    expect(requestRoomControl).toHaveBeenCalledWith('focus', 'agent:11');
    expect(get(terminalInputRequest)).toEqual({
      sessionId: 11,
      text: 'vite build failed',
    });
    expect(get(terminalChatInputRequest)).toBeNull();
  });

  it('reveals a side chat tab and sends text to its composer', () => {
    structuredChatPanes.set({ [-5]: 'claude' });
    sideChats.set({ list: [{ paneId: -5, parentPaneId: 10, projectId: 'proj-1' }], show: null });

    const sent = sendSelectionToAgentComposer(-5, 'single line error');
    expect(sent?.id).toBe(-5);
    expect(get(sideChats).show?.paneId).toBe(-5);
    expect(get(terminalChatInputRequest)).toEqual({
      sessionId: -5,
      text: 'single line error',
      image: null,
    });
  });

  it('formats single-line vs multi-line selections cleanly', () => {
    expect(formatSelectionForComposer('  hello  ', 'Chat')).toBe('hello');
    expect(formatSelectionForComposer('a\nb\n', 'Chat')).toBe('```\na\nb\n```');
    expect(formatSelectionForComposer('a\nb\n', 'Terminal')).toBe('a\nb');
  });
});
