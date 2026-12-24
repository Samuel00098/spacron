import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  showProjectListChat: vi.fn(),
  startStandaloneStructuredChat: vi.fn(),
  restUntouchedProjectChats: vi.fn(async () => {}),
  topProjectListChat: vi.fn((projectId: string): { id: string } | null => ({ id: `chat-${projectId}` })),
  createProjectListChat: vi.fn((projectId: string): { id: string } => ({ id: `another-${projectId}` })),
  emptyOrNewProjectListChat: vi.fn((projectId: string): { id: string } => ({ id: `new-${projectId}` })),
}));

vi.mock('$lib/stores/chatNavigation', () => ({
  showProjectListChat: h.showProjectListChat,
  startStandaloneStructuredChat: h.startStandaloneStructuredChat,
}));
vi.mock('$lib/services/structured-chat/standalone-structured', () => ({
  topProjectListChat: h.topProjectListChat,
  restUntouchedProjectChats: h.restUntouchedProjectChats,
  createProjectListChat: h.createProjectListChat,
  emptyOrNewProjectListChat: h.emptyOrNewProjectListChat,
}));

import { get } from './storeCompat';
import { projectListChat } from './projectListChatOpen';
import { useWorkspaceStore } from './zustand/workspace';
import { __resetDefaultChatForTests, noteProjectChatShown, noteProjectOpened, openBlankProjectThread, openNewProjectThread, openNextProjectChat, openProjectOnBlankThread, openProjectStartChat, openStartupStandaloneChat, projectOpenRequests } from './defaultChat';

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

describe('after a chat is deleted', () => {
  beforeEach(() => {
    __resetDefaultChatForTests();
    projectListChat.set({ projectId: 'p1', recordId: 'gone' });
    vi.clearAllMocks();
  });

  it('shows another open chat of the project and creates none', async () => {
    await openNextProjectChat('p1', 'gone', 'C:/App');
    expect(h.showProjectListChat.mock.calls).toEqual([['p1', 'chat-p1']]);
    expect(h.emptyOrNewProjectListChat).not.toHaveBeenCalled();
  });

  it('starts a new chat when it was the only one', async () => {
    h.topProjectListChat.mockReturnValueOnce(null);
    await openNextProjectChat('p1', 'gone', 'C:/App');
    expect(h.showProjectListChat.mock.calls).toEqual([['p1', 'new-p1']]);
  });
});

describe('opening a project', () => {
  const activate = (id: string | null) => useWorkspaceStore.setState({
    activeProjectId: id,
    projects: new Map(id ? [[id, { id, name: id, root_path: `C:/${id}` } as never]] : []),
  });

  beforeEach(() => {
    __resetDefaultChatForTests();
    projectListChat.set(null);
    vi.clearAllMocks();
    activate(null);
  });

  it('lands on a blank thread, not the chat that was showing or the top one', async () => {
    projectListChat.set({ projectId: 'p1', recordId: 'showing' });
    await openProjectOnBlankThread(async () => activate('p1'));
    expect(h.showProjectListChat.mock.calls).toEqual([['p1', 'new-p1']]);
    expect(h.topProjectListChat).not.toHaveBeenCalled();
  });

  it('does not let the empty stage bring back an old chat while the project opens', async () => {
    await openProjectOnBlankThread(async () => {
      activate('p1');
      await openProjectStartChat('p1', 'C:/p1');
    });
    await openProjectStartChat('p1', 'C:/p1');
    expect(h.showProjectListChat.mock.calls).toEqual([['p1', 'new-p1']]);
  });

  it('starts nothing when the picker is cancelled or the project fails to open', async () => {
    activate('p1');
    expect(await openProjectOnBlankThread(async () => false)).toBe(false);
    await expect(openProjectOnBlankThread(async () => { throw new Error('gone'); })).rejects.toThrow('gone');
    expect(h.showProjectListChat).not.toHaveBeenCalled();
    // The empty stage is asked to fill itself again.
    expect(get(projectOpenRequests)).toBe(2);
    await openProjectStartChat('p1', 'C:/p1');
    expect(h.showProjectListChat).toHaveBeenCalledWith('p1', 'chat-p1');
  });

  it('makes another thread when the user asks for a new one, whatever is blank already', async () => {
    activate('p1');
    await openNewProjectThread('p1');
    expect(h.showProjectListChat.mock.calls).toEqual([['p1', 'another-p1']]);
    expect(h.emptyOrNewProjectListChat).not.toHaveBeenCalled();
  });

  it('shows a blank thread in a project that is already open, as after a clone', async () => {
    activate('p1');
    await openBlankProjectThread();
    expect(h.showProjectListChat).toHaveBeenCalledWith('p1', 'new-p1');
  });
});
