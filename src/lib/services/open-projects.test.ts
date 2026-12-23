import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openWorkspace: vi.fn(),
  switchToProject: vi.fn(),
  noteProjectChatShown: vi.fn(),
}));

vi.mock('$lib/stores/workspace', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    projects: writable(new Map()),
    activeProjectId: writable(null),
    recentWorkspaces: writable([]),
    openWorkspace: mocks.openWorkspace,
    switchToProject: mocks.switchToProject,
  };
});
vi.mock('$lib/stores/defaultChat', () => ({ noteProjectChatShown: mocks.noteProjectChatShown }));

import { activeProjectId, projects, recentWorkspaces } from '$lib/stores/workspace';
import type { Workspace } from '$lib/types/workspace';
import { activateOpenProject, listOpenProjects } from './open-projects';

const ws = (id: string, name: string, ...project_paths: string[]) => ({ id, name, project_paths }) as Workspace;
const project = (id: string, root_path: string) => [id, { id, name: id, root_path }] as never;

beforeEach(() => {
  vi.resetAllMocks();
  projects.set(new Map([project('one', 'C:\\work\\one')]));
  activeProjectId.set('one');
  recentWorkspaces.set([ws('w1', 'One', 'C:\\work\\one'), ws('w2', 'Two', 'C:\\work\\two')]);
});

describe('open projects', () => {
  it('lists every sidebar project once, not only the loaded one', () => {
    expect(listOpenProjects([
      ws('w1', 'One', 'C:\\work\\one'),
      ws('w2', 'Pair', 'C:\\work\\two', 'C:/work/three'),
      ws('w3', 'Again', 'C:/work/one'),
      ws('w4', 'Empty'),
    ]).map((p) => [p.workspaceId, p.name])).toEqual([['w1', 'One'], ['w2', 'two'], ['w2', 'three']]);
  });

  it('stays put when the project is already on screen', async () => {
    expect(await activateOpenProject({ workspaceId: 'w1', root_path: 'C:/work/one' })).toBe('one');
    expect(mocks.openWorkspace).not.toHaveBeenCalled();
    expect(mocks.switchToProject).not.toHaveBeenCalled();
  });

  it('loads another project’s workspace before switching to it', async () => {
    mocks.openWorkspace.mockImplementation(async () => { projects.set(new Map([project('two', 'C:\\work\\two')])); });
    expect(await activateOpenProject({ workspaceId: 'w2', root_path: 'C:\\work\\two' })).toBe('two');
    expect(mocks.openWorkspace).toHaveBeenCalledWith('w2');
    expect(mocks.switchToProject).toHaveBeenCalledWith('two');
    expect(mocks.noteProjectChatShown).toHaveBeenCalledWith('two');
  });

  it('says so when the project will not open', async () => {
    await expect(activateOpenProject({ workspaceId: 'w2', root_path: 'C:\\work\\two' })).rejects.toThrow('Could not open this project.');
  });
});
