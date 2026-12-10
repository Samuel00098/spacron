import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  showProjectListChat: vi.fn(),
  startStandaloneStructuredChat: vi.fn(),
  topProjectListChat: vi.fn((projectId: string): { id: string } | null => ({ id: `chat-${projectId}` })),
  emptyOrNewProjectListChat: vi.fn((projectId: string): { id: string } => ({ id: `new-${projectId}` })),
}));

vi.mock('$lib/stores/chatNavigation', () => ({
  showProjectListChat: h.showProjectListChat,
  startStandaloneStructuredChat: h.startStandaloneStructuredChat,
}));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  topProjectListChat: h.topProjectListChat,
  emptyOrNewProjectListChat: h.emptyOrNewProjectListChat,
}));

import { projectListChat } from './projectListChatOpen';
import { __resetDefaultChatForTests, noteProjectChatShown, noteProjectOpened, openProjectStartChat, openStartupStandaloneChat } from './defaultChat';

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

  it("opens the project's top chat, not again after it is closed, and again when the project is opened", async () => {
    await openProjectStartChat('p1', 'C:/App');
    expect(h.topProjectListChat).toHaveBeenCalledWith('p1', 'C:/App');
    expect(h.showProjectListChat).toHaveBeenCalledWith('p1', 'chat-p1');
    // The user closed it: the empty stage stays.
    await openProjectStartChat('p1', 'C:/App');
    expect(h.showProjectListChat).toHaveBeenCalledTimes(1);
    // Another project, then back: each opens its chat.
    await openProjectStartChat('p2', 'C:/Two');
    await openProjectStartChat('p1', 'C:/App');
    expect(h.showProjectListChat).toHaveBeenCalledTimes(3);
    // Clicking the project again opens it even with no switch in between.
    noteProjectOpened();
    await openProjectStartChat('p1', 'C:/App');
    expect(h.showProjectListChat).toHaveBeenCalledTimes(4);
  });

  it('creates and opens a new chat automatically for a project with no chats yet', async () => {
    h.topProjectListChat.mockReturnValueOnce(null);
    await openProjectStartChat('p1', 'C:/App');
    expect(h.emptyOrNewProjectListChat).toHaveBeenCalledWith('p1', 'C:/App');
    expect(h.showProjectListChat).toHaveBeenCalledWith('p1', 'new-p1');
  });

  it('leaves a chat the user opened from the sidebar alone', async () => {
    noteProjectChatShown('p2');
    await openProjectStartChat('p2', 'C:/Two');
    projectListChat.set({ projectId: 'p3', recordId: 'mine' });
    await openProjectStartChat('p3', 'C:/Three');
    expect(h.showProjectListChat).not.toHaveBeenCalled();
  });

  it('keeps a sidebar chat from another project when the workspace default is loading', async () => {
    const openingDefault = openProjectStartChat('p1', 'C:/App');
    projectListChat.set({ projectId: 'p2', recordId: 'picked' });
    await openingDefault;
    expect(h.showProjectListChat).not.toHaveBeenCalled();
  });

  it('skips a pending default when a chat in another project is selected during the switch', async () => {
    const openingDefault = openProjectStartChat('p1', 'C:/App');
    noteProjectChatShown('p2');
    await openingDefault;
    await openProjectStartChat('p2', 'C:/Other');
    expect(h.showProjectListChat).not.toHaveBeenCalled();
  });
});
