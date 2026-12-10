import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  close: vi.fn(),
  get: vi.fn(),
  relaunch: vi.fn(),
  markPane: vi.fn(),
  forgetPane: vi.fn(),
  setHistory: vi.fn(),
  toast: vi.fn(),
  readTranscript: vi.fn(),
  quit: vi.fn(),
  panes: [{ id: 1, agentPreset: 'codex', isRunning: true }],
}));

vi.mock('$lib/stores/storeCompat', () => ({ get: (value: unknown) => value }));
vi.mock('$lib/stores/notification', () => ({ showToast: mocks.toast }));
vi.mock('$lib/stores/terminal', () => ({
  allProjectSessions: mocks.panes,
  sessions: mocks.panes,
  getAgentDisplayName: () => null,
  getSessionRoot: () => '/project',
  getSessionAgentStartedAt: () => 10,
  relaunchAgentInSession: mocks.relaunch,
}));
vi.mock('$lib/services/terminal-chat', () => ({
  getBoundTranscript: () => 'conversation',
  permissionArgs: () => '',
  quitAgentCli: mocks.quit,
  readTerminalTranscript: mocks.readTranscript,
  resumeArgs: (_agent: string, id: string) => `resume ${id}`,
  sessionPermissionMode: () => 'default',
  setTerminalChatView: vi.fn(),
  shellPromptShowing: () => false,
  transcriptAgentFor: () => 'codex',
}));
vi.mock('$lib/services/terminal-screen', () => ({ readTerminalScreen: () => null }));
vi.mock('./panes', () => ({
  forgetStructuredChatPane: mocks.forgetPane,
  markStructuredChatPane: mocks.markPane,
  setStructuredChatHistory: mocks.setHistory,
  structuredChatAgentFor: () => 'codex',
  structuredChatHistory: { 1: [{ kind: 'user', text: 'Earlier terminal message' }] },
  structuredChatPanes: {},
  structuredChatPreset: () => 'codex',
}));
vi.mock('./registry', () => ({
  structuredChatProvider: () => ({
    label: 'Codex',
    start: mocks.start,
    close: mocks.close,
    get: mocks.get,
    conversationId: () => 'conversation',
  }),
}));
vi.mock('./defaults', () => ({ structuredAccessFor: () => 'default' }));

import { continueInChat, continueInTerminal } from './switch';

describe('switching agent views', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.panes.splice(0, mocks.panes.length, { id: 1, agentPreset: 'codex', isRunning: true });
    mocks.get.mockReturnValue({ status: 'ready', approvals: [] });
    mocks.close.mockResolvedValue(undefined);
    mocks.relaunch.mockResolvedValue(true);
    mocks.quit.mockResolvedValue(true);
    mocks.readTranscript.mockResolvedValue({ sessionId: 'conversation', messages: [], busy: false });
  });

  afterEach(() => vi.useRealTimers());

  it('waits for a terminal turn before quitting the CLI and opening Chat', async () => {
    vi.useFakeTimers();
    mocks.readTranscript.mockResolvedValue({ sessionId: 'conversation', messages: [], busy: true });
    const switching = continueInChat(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.quit).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledTimes(1);

    mocks.readTranscript.mockResolvedValue({ sessionId: 'conversation', messages: [], busy: false });
    await vi.advanceTimersByTimeAsync(750);
    await expect(switching).resolves.toBe(true);
    expect(mocks.quit).toHaveBeenCalledOnce();
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  it('waits for Chat to finish before closing its agent to open Terminal', async () => {
    vi.useFakeTimers();
    mocks.get.mockReturnValue({ status: 'working', approvals: [] });
    const switching = continueInTerminal(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.relaunch).not.toHaveBeenCalled();

    mocks.get.mockReturnValue({ status: 'ready', approvals: [{ requestId: 1 }] });
    await vi.advanceTimersByTimeAsync(750);
    expect(mocks.close).not.toHaveBeenCalled();

    mocks.get.mockReturnValue({ status: 'ready', approvals: [] });
    await vi.advanceTimersByTimeAsync(11_000);
    await switching;
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });

  it('drops the queued switch when the pane closes', async () => {
    vi.useFakeTimers();
    mocks.readTranscript.mockResolvedValue({ sessionId: 'conversation', messages: [], busy: true });
    const switching = continueInChat(1);
    await vi.advanceTimersByTimeAsync(750);
    mocks.panes.length = 0;
    await vi.advanceTimersByTimeAsync(750);
    await expect(switching).resolves.toBe(true);
    expect(mocks.quit).not.toHaveBeenCalled();
  });

  it('restarts the original terminal conversation if chat startup rejects', async () => {
    mocks.start.mockRejectedValueOnce(new Error('Chat failed to launch'));

    await expect(continueInChat(1)).resolves.toBe(true);
    expect(mocks.close).toHaveBeenCalledWith(1);
    expect(mocks.forgetPane).toHaveBeenCalledWith(1);
    expect(mocks.relaunch).toHaveBeenCalledWith(1, 'codex', 'resume conversation');
    expect(mocks.toast).toHaveBeenCalledWith('Returned to the terminal. Chat startup failed (Chat failed to launch).', 'warning', 8000);
  });

  it('reopens the chat with its history when terminal startup rejects', async () => {
    mocks.relaunch.mockRejectedValueOnce(new Error('Terminal failed to launch'));

    await expect(continueInTerminal(1)).resolves.toBeUndefined();
    expect(mocks.setHistory).toHaveBeenCalledWith(1, [{ kind: 'user', text: 'Earlier terminal message' }]);
    expect(mocks.start).toHaveBeenCalledWith(1, '/project', { resumeId: 'conversation', access: 'default' });
    expect(mocks.toast).toHaveBeenCalledWith("Couldn't start Codex in this terminal. Staying in the chat.", 'warning', 8000);
  });
});
