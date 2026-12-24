import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
    clear: () => saved.clear(),
  });
  return {
  local: vi.fn(),
  server: vi.fn(),
  toast: vi.fn(),
  move: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
  start: vi.fn(async () => -1),
  detach: vi.fn(async () => {}),
  collect: vi.fn(async () => true),
  publish: vi.fn(async () => {}),
  dialog: vi.fn(),
  state: null as null | { status: string; approvals: unknown[] },
  stores: {} as Record<string, any>,
  };
});

vi.mock('@tauri-apps/api/core', () => ({ invoke: h.local }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: h.dialog }));
vi.mock('./backend', () => ({ backendInvoke: h.server }));
vi.mock('$lib/stores/notification', () => ({ showToast: h.toast }));
vi.mock('$lib/stores/chatNavigation', () => ({ showProjectListChat: vi.fn() }));
vi.mock('$lib/stores/agentAccounts', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { accountsState: writable({}), activeAccount: () => ({ id: 'work', label: 'Work' }) };
});
vi.mock('$lib/stores/remoteWorkspace', async () => {
  const { writable, get } = await import('$lib/stores/storeCompat');
  const activeRemoteId = writable<string | null>(null);
  const remoteConnections = writable([{ id: 's1', name: 'Box' }]);
  Object.assign(h.stores, { activeRemoteId, remoteConnections });
  return {
    activeRemoteId,
    remoteConnections,
    connectRemote: vi.fn(async (id: string) => { if (id !== 'down') activeRemoteId.set(id); }),
    disconnectRemote: vi.fn(async () => { if (get(activeRemoteId)) activeRemoteId.set(null); }),
  };
});
vi.mock('$lib/stores/workspace', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  const projects = writable(new Map<string, any>());
  const activeProjectId = writable<string | null>(null);
  const add = (id: string, root_path: string) => {
    projects.update((all: Map<string, any>) => new Map(all).set(id, { id, name: 'app', root_path }));
    activeProjectId.set(id);
  };
  Object.assign(h.stores, { projects, activeProjectId, add });
  return {
    projects,
    activeProjectId,
    openRemoteFolder: vi.fn(async (path: string) => add('remote:s1:x', path)),
    openProjectByPath: vi.fn(async (path: string) => add('opened', path)),
  };
});
vi.mock('./chat-machine', () => ({ currentMachine: () => ({ id: 's1', name: 'Box' }) }));
vi.mock('./remote-send', () => ({ boxFolderName: (p: string) => p.split(/[\\/]/).pop() }));
vi.mock('./phone-link', () => ({ publishServerSnapshot: h.publish }));
vi.mock('./structured-chat/registry', () => ({ structuredChatProvider: () => ({ get: () => h.state }) }));
vi.mock('./structured-chat/standalone-structured', () => ({ ensureStandaloneRecordStarted: h.start, moveChatToProject: h.move }));
vi.mock('./structured-chat/session-store', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  const structuredSessions = writable<Record<string, any>>({});
  Object.assign(h.stores, { structuredSessions });
  return {
    structuredSessions,
    collectServerChat: h.collect,
    detachStructuredPaneForRecord: h.detach,
    findPaneForRecord: () => (h.state ? 1 : null),
  };
});

import { get } from '$lib/stores/storeCompat';
import { rememberServerProject, serverProjects, serverQuestion } from '$lib/stores/serverProjects';
import { openRemoteFolder } from '$lib/stores/workspace';
import { compareCopies, openOnServer, openServerProject } from './open-on-server';
import { machineMoveFor, moveChatBack, moveChatToServer, projectCopies } from './move-chat-machine';

const chat = (patch: Record<string, unknown> = {}) => ({
  id: 'c1', provider: 'claude', listChat: true, projectId: 'p1', cwd: 'C:\\work\\app', machine: null, view: 'chat', ...patch,
});
const packed = { size: 5, originUrl: null, branch: 'main', head: 'h1', tree: 't1', prefix: '' };
const copy = { connId: 's1', local: 'C:\\work\\app', project: 'C:\\work\\app', remote: '/ws/app', head: 'h0', tree: 't0' };
const saveCopies = (...copies: unknown[]) => localStorage.setItem('spacron:project-copies', JSON.stringify(copies));
const lastToast = () => h.toast.mock.calls.at(-1)!;
const callOf = (mock: typeof h.local, cmd: string) => mock.mock.calls.find((c) => c[0] === cmd)?.[1];

let savedBranch: string | null;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  savedBranch = null;
  h.state = { status: 'ready', approvals: [] };
  h.stores.activeRemoteId.set(null);
  h.stores.projects.set(new Map());
  h.stores.add('p1', 'C:\\work\\app');
  h.stores.structuredSessions.set({ c1: chat() });
  h.local.mockImplementation(async (cmd: string, args: any) => {
    if (cmd === 'project_sync_pack') return { ...packed, bundlePath: 'b' };
    if (cmd === 'project_send_read_chunk') return 'data';
    if (cmd === 'project_sync_has_copy') return true;
    if (cmd === 'project_sync_write_chunk') return 'dl';
    if (cmd === 'project_sync_apply') return { path: args.root ?? `${args.parent}\\${args.name}`, savedBranch };
    return null;
  });
  h.server.mockImplementation(async (cmd: string, args: any) => {
    if (cmd === 'remote_project_apply') return { path: args.path ?? '/ws/app', savedBranch };
    if (cmd === 'remote_project_pack') return { ...packed, uploadId: 'u' };
    if (cmd === 'remote_project_read_chunk') return 'data';
    return {};
  });
});

describe('moving a chat to a server', () => {
  it('sends the project, starts the agent there and tells phones about it', async () => {
    expect(await moveChatToServer('c1', 's1')).toBe(true);
    expect(callOf(h.server, 'remote_project_apply')).toMatchObject({ name: 'app', branch: 'main' });
    expect(h.move).toHaveBeenCalledWith('c1', { id: 'remote:s1:x', name: 'app', root_path: '/ws/app' },
      expect.objectContaining({ machine: { id: 's1', name: 'Box' }, accountId: null }));
    expect(h.start).toHaveBeenCalledWith('c1');
    expect(h.publish).toHaveBeenCalled();
    expect(projectCopies()).toEqual([{ ...copy, head: 'h1', tree: 't1' }]);
    expect(lastToast()[0]).toMatch(/close this computer/);
  });

  it('does not promise the phone can go on when the agent did not start', async () => {
    h.start.mockRejectedValueOnce(new Error('not installed'));
    expect(await moveChatToServer('c1', 's1')).toBe(true);
    expect(h.publish).not.toHaveBeenCalled();
    expect(lastToast()[0]).toMatch(/has not started/);
  });

  it('sends only what is new to a copy that is there, and a new copy when it is gone', async () => {
    saveCopies(copy);
    await moveChatToServer('c1', 's1');
    expect(callOf(h.local, 'project_sync_pack').base).toBe('h0');
    expect(callOf(h.server, 'remote_project_apply')).toMatchObject({ path: '/ws/app', syncedHead: 'h0', syncedTree: 't0' });

    vi.clearAllMocks();
    h.stores.activeRemoteId.set(null);
    const normal = h.server.getMockImplementation()!;
    h.server.mockImplementation(async (cmd, args) => {
      if (cmd === 'remote_list_folders') throw new Error('Folder not found: /ws/app');
      return normal(cmd, args);
    });
    await moveChatToServer('c1', 's1');
    expect(callOf(h.local, 'project_sync_pack').base).toBeNull();
    expect(callOf(h.server, 'remote_project_apply')).toMatchObject({ name: 'app' });
  });

  it('leaves the chat here, connected as before, when the copy has other changes', async () => {
    saveCopies(copy);
    savedBranch = 'spacron/from-my-computer';
    expect(await moveChatToServer('c1', 's1')).toBe(false);
    expect(h.move).not.toHaveBeenCalled();
    expect(h.start).toHaveBeenCalledWith('c1');
    expect(projectCopies()).toEqual([copy]);
    expect(lastToast()[0]).toMatch(/nothing there was overwritten.*spacron\/from-my-computer/);
  });

  it('refuses while the agent works, and when the server is out of reach', async () => {
    h.state = { status: 'working', approvals: [] };
    expect(await moveChatToServer('c1', 's1')).toBe(false);
    expect(h.detach).not.toHaveBeenCalled();
    h.state = { status: 'ready', approvals: [] };
    h.stores.remoteConnections.set([{ id: 'down', name: 'Down' }]);
    expect(await moveChatToServer('c1', 'down')).toBe(false);
    expect(h.move).not.toHaveBeenCalled();
    h.stores.remoteConnections.set([{ id: 's1', name: 'Box' }]);
  });
});

describe('moving a chat back', () => {
  const remote = chat({ cwd: '/ws/app', projectId: 'remote:s1:x', machine: { id: 's1', name: 'Box' } });
  beforeEach(() => {
    h.state = null;
    h.stores.structuredSessions.set({ c1: remote });
  });

  it('brings the work into the folder it left', async () => {
    saveCopies(copy);
    expect(await moveChatBack('c1')).toBe(true);
    expect(h.collect).toHaveBeenCalledWith('c1');
    expect(callOf(h.local, 'project_sync_apply')).toMatchObject({ root: 'C:\\work\\app', syncedHead: 'h0' });
    expect(h.move).toHaveBeenCalledWith('c1', { id: 'p1', name: 'app', root_path: 'C:\\work\\app' },
      expect.objectContaining({ machine: null, accountId: 'work' }));
    expect(projectCopies()[0]).toMatchObject({ head: 'h1', tree: 't1' });
  });

  it('asks where to put a project that was never here, and stops when none is chosen', async () => {
    h.dialog.mockResolvedValueOnce(null);
    expect(await moveChatBack('c1')).toBe(false);
    expect(h.server).not.toHaveBeenCalled();
    h.dialog.mockResolvedValueOnce('D:\\code');
    expect(await moveChatBack('c1')).toBe(true);
    expect(callOf(h.local, 'project_sync_apply')).toMatchObject({ parent: 'D:\\code', name: 'app' });
    expect(h.move.mock.calls[0][1]).toMatchObject({ id: 'opened', root_path: 'D:\\code\\app' });
  });

  it('waits for a turn a phone started', async () => {
    saveCopies(copy);
    h.collect.mockResolvedValueOnce(false);
    expect(await moveChatBack('c1')).toBe(false);
    expect(h.detach).not.toHaveBeenCalled();
    expect(lastToast()[0]).toMatch(/still working on Box/);
    expect(h.stores.activeRemoteId).toBeDefined();
  });
});

it('offers the way that fits the chat', () => {
  const way = (patch: Record<string, unknown>) => machineMoveFor(chat(patch) as never);
  expect(way({})).toBe('to-server');
  expect(way({ machine: { id: 's1', name: 'Box' } })).toBe('back');
  expect(way({ side: {} })).toBeNull();
  expect(way({ view: 'terminal' })).toBeNull();
  expect(way({ machine: undefined, projectId: 'remote:s1' })).toBeNull();
});

describe('settings files git ignores', () => {
  const files = [{ path: '.env', text: 'A=1' }, { path: 'api/.env', text: 'B=2' }];
  const offer = (choice: 'confirm' | 'cancel') => {
    const local = h.local.getMockImplementation()!;
    const server = h.server.getMockImplementation()!;
    h.local.mockImplementation(async (cmd, args) => (cmd === 'project_sync_private' ? files : local(cmd, args)));
    h.server.mockImplementation(async (cmd, args) => {
      if (cmd === 'remote_project_missing') return ['.env'];
      if (cmd === 'remote_project_private') return ['.env'];
      return server(cmd, args);
    });
    return serverQuestion.subscribe((q) => { if (q) queueMicrotask(() => q.answer({ choice, option: null })); });
  };

  it('sends only the ones the server lacks, after a yes', async () => {
    const off = offer('confirm');
    expect(await moveChatToServer('c1', 's1')).toBe(true);
    off();
    expect(callOf(h.server, 'remote_project_private')).toEqual({ path: '/ws/app', files: [files[0]] });
    expect(lastToast()[0]).toContain('.env went along');
  });

  it('keeps them here after a no', async () => {
    const off = offer('cancel');
    expect(await moveChatToServer('c1', 's1')).toBe(true);
    off();
    expect(callOf(h.server, 'remote_project_private')).toBeUndefined();
  });
});

describe('opening a project on a server', () => {
  const at = (head: string, tree: string, patch = {}) => ({ repo: 'git/app', prefix: '', head, tree, clean: true, contains: false, ...patch });
  let here: ReturnType<typeof at>, there: ReturnType<typeof at>, found: string[], asked: string[], choice: 'confirm' | 'alternative' | 'cancel';
  let off: () => void;

  beforeEach(() => {
    [here, there, found, asked, choice] = [at('h1', 't1'), at('h1', 't1'), ['/ws/app'], [], 'confirm'];
    const local = h.local.getMockImplementation()!;
    const server = h.server.getMockImplementation()!;
    h.local.mockImplementation(async (cmd, args) => (cmd === 'project_sync_state' ? here : local(cmd, args)));
    h.server.mockImplementation(async (cmd, args) => {
      if (cmd === 'remote_project_find') return found;
      if (cmd === 'remote_project_state') return there;
      return server(cmd, args);
    });
    off = serverQuestion.subscribe((q) => {
      if (!q) return;
      asked.push(q.title);
      queueMicrotask(() => q.answer({ choice, option: q.options?.[1] ?? null }));
    });
  });
  afterEach(() => off());
  const open = () => openOnServer('C:\\work\\app', 'app', 's1');
  const opened = () => vi.mocked(openRemoteFolder).mock.calls.at(-1)?.[0];

  it('opens a matching copy without asking and remembers it', async () => {
    expect(await open()).toBe(true);
    expect(asked).toEqual([]);
    expect(opened()).toBe('/ws/app');
    expect(projectCopies()).toMatchObject([{ remote: '/ws/app', head: 'h1', tree: 't1' }]);
  });

  it('sends the project when the server has none, and goes back here after a no', async () => {
    found = [];
    choice = 'cancel';
    expect(await open()).toBe(false);
    expect(get(h.stores.activeRemoteId)).toBeNull();
    expect(callOf(h.server, 'remote_project_apply')).toBeUndefined();
    choice = 'confirm';
    expect(await open()).toBe(true);
    expect(callOf(h.server, 'remote_project_apply')).toMatchObject({ name: 'app' });
  });

  it('lets the user pick between several copies and opens the same subfolder', async () => {
    found = ['/ws/a', '/ws/b'];
    here = at('h1', 't1', { prefix: 'web' });
    expect(await open()).toBe(true);
    expect(opened()).toBe('/ws/b/web');
  });

  it('offers newer work from here, on top of what the server has', async () => {
    here = at('h2', 't2', { contains: true });
    choice = 'alternative';
    expect(await open()).toBe(true);
    expect(callOf(h.server, 'remote_project_apply')).toBeUndefined();
    choice = 'confirm';
    expect(await open()).toBe(true);
    expect(callOf(h.local, 'project_sync_pack').base).toBe('h1');
  });

  it('warns when both changed and sends nothing', async () => {
    here = at('h2', 't2');
    there = at('h3', 't3');
    expect(await open()).toBe(true);
    expect(asked).toEqual(['Both copies have changed']);
    expect(callOf(h.server, 'remote_project_apply')).toBeUndefined();
    expect(projectCopies()).toEqual([]);
  });

  it('offers to drop a listed project that is gone from the server', async () => {
    rememberServerProject('s1', 'old', '/ws/old');
    vi.mocked(openRemoteFolder).mockRejectedValueOnce(new Error('Folder not found: /ws/old'));
    expect(await openServerProject(get(serverProjects)[0])).toBe(false);
    lastToast()[4].onClick();
    expect(get(serverProjects)).toEqual([]);
  });

  it('compares copies', () => {
    const base = { head: 'h1', tree: 't1' };
    expect(compareCopies(at('h1', 't1'), at('h2', 't2'), base)).toBe('ahead');
    expect(compareCopies(at('h2', 't2'), at('h1', 't1'), base)).toBe('behind');
    expect(compareCopies(at('h1', 't1'), at('h2', 't2', { contains: true }), null)).toBe('ahead');
    // Uncommitted work on the server is never written over.
    expect(compareCopies(at('h2', 't2', { contains: true }), at('h1', 't9', { clean: false }), null)).toBe('both');
  });
});
