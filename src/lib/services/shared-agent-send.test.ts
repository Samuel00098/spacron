import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  activeProject: { value: { id: 'active', root_path: '/active' } },
  activeProjectId: { value: 'active' },
  projects: { value: new Map([['selected', { id: 'selected', root_path: '/selected' }]]) },
  switchToProject: vi.fn(),
  showProject: vi.fn(),
  showStandalone: vi.fn(),
  projectRecord: vi.fn(() => ({ id: 'project-chat' })),
  standaloneRecord: vi.fn(() => ({ id: 'standalone-chat' })),
  send: vi.fn(),
  getState: vi.fn(() => ({ status: 'ready', error: null })),
}));

vi.mock('$lib/stores/storeCompat', () => ({ get: (store: { value: unknown }) => store.value }));
vi.mock('$lib/stores/workspace', () => ({
  activeProject: mocks.activeProject,
  activeProjectId: mocks.activeProjectId,
  projects: mocks.projects,
  switchToProject: mocks.switchToProject,
}));
vi.mock('$lib/stores/chatNavigation', () => ({
  showProjectListChat: mocks.showProject,
  showStandaloneStructuredChat: mocks.showStandalone,
}));
vi.mock('$lib/stores/projectWorktrees', () => ({ workingRootFor: (_id: string, root: string) => root }));
vi.mock('$lib/stores/projectSettings', () => ({
  allProjectSettings: { value: {} },
  projectConfigFor: () => null,
}));
vi.mock('./bots/bots', () => ({ closeBots: vi.fn() }));
vi.mock('./structured-chat/panes', () => ({
  structuredChatAgentFor: (command: string) => command === 'agy' ? 'antigravity' : null,
}));
vi.mock('./structured-chat/registry', () => ({
  structuredChatProvider: () => ({ get: mocks.getState }),
}));
vi.mock('./structured-chat/session-store', () => ({
  createProjectListChatRecord: mocks.projectRecord,
  createStandaloneStructuredRecord: mocks.standaloneRecord,
}));
vi.mock('./structured-chat/standalone-structured', () => ({
  sendStandaloneStructuredMessage: mocks.send,
  virtualPaneForStandaloneRecord: () => -52,
}));

import { sendToSharedAgentChat } from './shared-agent-send';

describe('sendToSharedAgentChat', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opens the selected project chat with the original agent, model, effort and worktree', async () => {
    await expect(sendToSharedAgentChat({
      projectId: 'selected', cwd: '/selected/worktree', command: 'agy',
      model: 'gemini-4-neon', effort: 'high', text: 'Inspect this', images: ['/screenshot.png'],
    })).resolves.toBe(-52);

    expect(mocks.switchToProject).toHaveBeenCalledWith('selected');
    expect(mocks.projectRecord).toHaveBeenCalledWith({
      projectId: 'selected', cwd: '/selected/worktree', provider: 'antigravity',
      model: 'gemini-4-neon', effort: 'high',
    });
    expect(mocks.showProject).toHaveBeenCalledWith('selected', 'project-chat');
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith('project-chat', 'Inspect this', ['/screenshot.png']);
    expect(mocks.standaloneRecord).not.toHaveBeenCalled();
  });

  it('opens the shared chat outside a project with the source workspace when provided', async () => {
    await sendToSharedAgentChat({
      projectId: null, command: 'agy', model: 'gemini-4-neon', effort: 'default',
      cwd: '/scratch', standaloneWorkspaceId: 'scratch', text: 'Continue here',
    });

    expect(mocks.standaloneRecord).toHaveBeenCalledWith({
      provider: 'antigravity', model: 'gemini-4-neon', effort: null,
      cwd: '/scratch', workspaceId: 'scratch',
    });
    expect(mocks.showStandalone).toHaveBeenCalledWith('standalone-chat');
    expect(mocks.switchToProject).not.toHaveBeenCalled();
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith('standalone-chat', 'Continue here', undefined);
  });

  it('rejects unsupported agents and missing projects without redirecting the message', async () => {
    await expect(sendToSharedAgentChat({ command: 'terminal-only', text: 'Hello' })).rejects.toThrow('supports Spacron chat');
    await expect(sendToSharedAgentChat({ projectId: 'missing', command: 'agy', text: 'Hello' })).rejects.toThrow('source project');
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.projectRecord).not.toHaveBeenCalled();
    expect(mocks.standaloneRecord).not.toHaveBeenCalled();
  });
});
