import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  source: { id: 'src' } as { id: string } | null,
  fork: vi.fn(),
  update: vi.fn(),
  noteShown: vi.fn(),
  showProject: vi.fn(),
  showStandalone: vi.fn(),
}));
vi.mock('./session-store', () => ({
  recordForPane: () => h.source,
  recordItemsSnapshot: () => [{ id: 'u1' }, { id: 'a1' }],
  forkStructuredSession: h.fork,
  updateStandaloneStructuredRecord: h.update,
}));
vi.mock('$lib/stores/defaultChat', () => ({ noteProjectChatShown: h.noteShown }));
vi.mock('$lib/stores/chatNavigation', () => ({
  showProjectListChat: h.showProject,
  showStandaloneStructuredChat: h.showStandalone,
}));

import { forkToNewChat } from './fork-chat';

describe('forking into a new chat', () => {
  beforeEach(() => { vi.clearAllMocks(); h.source = { id: 'src' }; });

  it('puts the copy in the project chat list and opens it, touching only the copy', async () => {
    h.fork.mockResolvedValue({ id: 'copy', projectId: 'proj', standalone: false });
    expect(await forkToNewChat(4, { through: 'u1' })).toMatchObject({ id: 'copy' });
    expect(h.fork).toHaveBeenCalledWith(4, { through: 'u1' });
    expect(h.update).toHaveBeenCalledOnce();
    expect(h.update).toHaveBeenCalledWith('copy', expect.objectContaining({ listChat: true, standalone: false, side: false }));
    expect(h.noteShown).toHaveBeenCalledWith('proj');
    expect(h.showProject).toHaveBeenCalledWith('proj', 'copy');
  });

  it('keeps a No Project chat in No Project, and copies through the last message by default', async () => {
    h.fork.mockResolvedValue({ id: 'copy', projectId: 'home', standalone: true });
    await forkToNewChat(4);
    expect(h.fork).toHaveBeenCalledWith(4, { through: 'a1' });
    expect(h.update).toHaveBeenCalledWith('copy', expect.objectContaining({ listChat: false, standalone: true, side: false }));
    expect(h.showStandalone).toHaveBeenCalledWith('copy');
    expect(h.showProject).not.toHaveBeenCalled();
  });

  it('opens nothing when there is nothing to fork', async () => {
    h.fork.mockResolvedValue(null);
    expect(await forkToNewChat(4)).toBeNull();
    h.source = null;
    expect(await forkToNewChat(4)).toBeNull();
    expect(h.update).not.toHaveBeenCalled();
    expect(h.showProject).not.toHaveBeenCalled();
  });
});
