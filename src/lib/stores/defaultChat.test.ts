import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  showProjectListChat: vi.fn(),
  startStandaloneStructuredChat: vi.fn(),
  emptyOrNewProjectListChat: vi.fn((projectId: string) => ({ id: `chat-${projectId}` })),
}));

vi.mock('$lib/stores/chatNavigation', () => ({
  showProjectListChat: h.showProjectListChat,
  startStandaloneStructuredChat: h.startStandaloneStructuredChat,
}));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  emptyOrNewProjectListChat: h.emptyOrNewProjectListChat,
}));

import { projectListChat } from './projectListChatOpen';
import { __resetDefaultChatForTests, noteProjectChatShown, openProjectStartChat, openStartupStandaloneChat } from './defaultChat';

describe('default chats', () => {
  beforeEach(() => {
    __resetDefaultChatForTests();
    projectListChat.set(null);
    vi.clearAllMocks();
  });

  it('opens the standalone chat once when the app starts with no project', async () => {
    await openStartupStandaloneChat();
    await openStartupStandaloneChat();
    expect(h.startStandaloneStructuredChat).toHaveBeenCalledTimes(1);
  });

  it('opens a chat in the project folder once per project', async () => {
    await openProjectStartChat('p1', 'C:/App');
    await openProjectStartChat('p1', 'C:/App');
    expect(h.emptyOrNewProjectListChat).toHaveBeenCalledWith('p1', 'C:/App');
    expect(h.showProjectListChat).toHaveBeenCalledTimes(1);
    expect(h.showProjectListChat).toHaveBeenCalledWith('p1', 'chat-p1');
  });

  it('leaves a chat the user opened from the sidebar alone', async () => {
    noteProjectChatShown('p2');
    await openProjectStartChat('p2', 'C:/Two');
    projectListChat.set({ projectId: 'p3', recordId: 'mine' });
    await openProjectStartChat('p3', 'C:/Three');
    expect(h.showProjectListChat).not.toHaveBeenCalled();
  });
});
