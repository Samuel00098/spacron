import { expect, it } from 'vitest';
import { noProjectTerminalId } from '$lib/stores/terminal';
import { resolvePaneProject } from './paneProject';

const a = { root_path: 'C:/a' };
const b = { root_path: 'C:/b' };
const base = { openProjects: new Map([['a', a], ['b', b]]), activeProject: a, liveCwd: null };

it('never gives a no-project shell the open project folder', () => {
  const session = { projectId: noProjectTerminalId('chat-1'), cwd: 'C:/chat' };
  for (const foreign of [true, false]) {
    expect(resolvePaneProject({ ...base, session, foreign })).toEqual({ project: null, folder: 'C:/chat', noProject: true });
  }
  expect(resolvePaneProject({ ...base, session, foreign: true, liveCwd: 'C:/chat/sub' }).folder).toBe('C:/chat/sub');
  expect(resolvePaneProject({ ...base, session: { ...session, cwd: null }, foreign: true }).folder).toBeNull();
});

it('uses the project a shell belongs to', () => {
  expect(resolvePaneProject({ ...base, session: { projectId: 'b' }, foreign: true })).toMatchObject({ project: b, folder: 'C:/b' });
  expect(resolvePaneProject({ ...base, session: { projectId: 'a' }, foreign: false })).toMatchObject({ project: a, folder: 'C:/a' });
});
