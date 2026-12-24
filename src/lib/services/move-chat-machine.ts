/**
 * Move a chat's work between this computer and a saved server.
 *
 * The project travels as git history plus the uncommitted work
 * (`project_sync.rs`); files git ignores stay behind. The agent at the other end
 * is a new one that is handed the conversation so far, as in any other chat move.
 *
 * Nothing about the chat changes until its project has arrived. If the copy at
 * the other end has changes of its own, it is left alone: the incoming work is
 * put on a branch there and the chat stays where it is.
 */
import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import { showToast } from '$lib/stores/notification';
import { showProjectListChat } from '$lib/stores/chatNavigation';
import { accountsState, activeAccount } from '$lib/stores/agentAccounts';
import { activeRemoteId, connectRemote, disconnectRemote, remoteConnections } from '$lib/stores/remoteWorkspace';
import { activeProjectId, openProjectByPath, openRemoteFolder, projects } from '$lib/stores/workspace';
import { backendInvoke } from './backend';
import { currentMachine } from './chat-machine';
import { offerPrivateFiles } from './private-files';
import { boxFolderName } from './remote-send';
import {
  collectServerChat,
  detachStructuredPaneForRecord,
  findPaneForRecord,
  structuredSessions,
  type StructuredSessionRecord,
} from './structured-chat/session-store';
import { structuredChatProvider } from './structured-chat/registry';
import { ensureStandaloneRecordStarted, moveChatToProject } from './structured-chat/standalone-structured';

const CHUNK = 2 * 1024 * 1024;
const COPIES_KEY = 'spacron:project-copies';

/** The same project on this computer and on a server, and when they last matched. */
export interface ProjectCopy {
  connId: string;
  /** The folder the chat works in here, and the project it belongs to. */
  local: string;
  project: string;
  remote: string;
  head: string;
  tree: string;
}

interface Packed {
  size: number;
  originUrl: string | null;
  branch: string | null;
  head: string;
  tree: string;
  prefix: string;
}

interface Applied {
  path: string;
  savedBranch: string | null;
  warnings?: string[];
}

const samePath = (a: string, b: string) => {
  const norm = (p: string) => {
    const path = p.replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-z]:/i.test(path) ? path.toLowerCase() : path;
  };
  return norm(a) === norm(b);
};

export function projectCopies(): ProjectCopy[] {
  try {
    const saved = JSON.parse(localStorage.getItem(COPIES_KEY) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

const sameCopy = (a: ProjectCopy, b: ProjectCopy) => a.connId === b.connId && samePath(a.local, b.local);

function forgetCopy(copy: ProjectCopy): void {
  localStorage.setItem(COPIES_KEY, JSON.stringify(projectCopies().filter((c) => !sameCopy(c, copy))));
}

export function saveCopy(copy: ProjectCopy): void {
  const others = projectCopies().filter((c) => !sameCopy(c, copy) && !(c.connId === copy.connId && samePath(c.remote, copy.remote)));
  localStorage.setItem(COPIES_KEY, JSON.stringify([...others, copy]));
}

/** The saved copy of a folder on the connected server, unless it is gone from there. */
export async function liveCopy(connId: string, local: string): Promise<ProjectCopy | null> {
  const copy = projectCopies().find((c) => c.connId === connId && samePath(c.local, local)) ?? null;
  if (!copy) return null;
  const gone = await backendInvoke('remote_list_folders', { path: copy.remote }).then(() => false, (e) => /not found/i.test(messageOf(e)));
  if (gone) forgetCopy(copy);
  return gone ? null : copy;
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Whether the menu offers a move at all, and which way. */
export function machineMoveFor(record: StructuredSessionRecord): 'to-server' | 'back' | null {
  if (record.side || record.arenaMetrics || record.view === 'terminal' || (!record.standalone && !record.listChat)) return null;
  if (record.machine) return 'back';
  // A chat from before machines were recorded may be on a server: its project says so.
  return record.projectId?.startsWith('remote:') ? null : 'to-server';
}

/** What is moving now: chat ids, or a project being opened on a server. */
export const moving = new Set<string>();

/** One move at a time: each one changes which computer the whole app works on. */
async function runMove(recordId: string, work: (record: StructuredSessionRecord) => Promise<string>): Promise<boolean> {
  const record = get(structuredSessions)[recordId];
  if (!record) return false;
  if (moving.size) {
    showToast('Another move is still running. Wait for it to finish.', 'warning');
    return false;
  }
  const pane = findPaneForRecord(recordId);
  const live = pane === null ? null : structuredChatProvider(record.provider)?.get(pane) ?? null;
  if (live?.status === 'working' || live?.approvals.length) {
    showToast('Wait for the response to finish before moving the chat.', 'warning');
    return false;
  }
  moving.add(recordId);
  const from = get(activeRemoteId);
  try {
    showToast(await work(record), 'success', 9000);
    return true;
  } catch (error) {
    await returnTo(from).catch(() => {});
    // The chat did not move, so its agent carries on where it was.
    if (live && get(activeRemoteId) === from) void ensureStandaloneRecordStarted(recordId).catch(() => {});
    showToast(messageOf(error), 'error', 15_000);
    return false;
  } finally {
    moving.delete(recordId);
  }
}

export async function returnTo(connId: string | null): Promise<void> {
  if (get(activeRemoteId) === connId) return;
  await disconnectRemote();
  if (connId) await connectRemote(connId);
}

export async function connectTo(connId: string, name: string): Promise<void> {
  if (get(activeRemoteId) === connId) return;
  await disconnectRemote();
  await connectRemote(connId);
  if (get(activeRemoteId) !== connId) throw new Error(`Could not connect to ${name}, so nothing was moved.`);
}

export function progress(what: string): (done: number, total: number) => void {
  let last = Date.now();
  return (done, total) => {
    if (done >= total || Date.now() - last < 8000) return;
    last = Date.now();
    showToast(`${what} ${Math.round((done / total) * 100)}%`, 'info');
  };
}

export async function sendProject(root: string, copy: ProjectCopy | null, server: string, onProgress: (done: number, total: number) => void) {
  const packed = await invoke<Packed & { bundlePath: string }>('project_sync_pack', { root, base: copy?.head ?? null });
  try {
    const uploadId = crypto.randomUUID();
    for (let offset = 0; offset < packed.size; offset += CHUNK) {
      const data = await invoke<string>('project_send_read_chunk', { path: packed.bundlePath, offset, length: CHUNK });
      await backendInvoke('remote_upload_chunk', { uploadId, offset, data });
      onProgress(offset + CHUNK, packed.size);
    }
    const applied = await backendInvoke<Applied>('remote_project_apply', {
      uploadId,
      branch: packed.branch,
      ...(copy
        ? { path: copy.remote, syncedHead: copy.head, syncedTree: copy.tree, from: 'my-computer' }
        : { name: boxFolderName(root), prefix: packed.prefix, originUrl: packed.originUrl }),
    });
    if (applied.savedBranch) throw new Error(conflict(`The copy on ${server}`, 'The work from this computer', applied.savedBranch));
    if (applied.warnings?.length) showToast(applied.warnings.join(' '), 'warning', 12_000);
    return { packed, path: applied.path };
  } finally {
    void invoke('project_send_cleanup', { path: packed.bundlePath }).catch(() => {});
  }
}

const conflict = (copy: string, work: string, branch: string) =>
  `${copy} has changes of its own, so nothing there was overwritten or moved. ${work} is there on the branch ${branch}. Merge it, then try again.`;

async function fetchProject(
  remote: string,
  copy: ProjectCopy | null,
  parent: string | null,
  server: string,
  onProgress: (done: number, total: number) => void,
) {
  const packed = await backendInvoke<Packed & { uploadId: string }>('remote_project_pack', { path: remote, base: copy?.head ?? null });
  let path: string | null = null;
  try {
    for (let offset = 0; offset < packed.size; offset += CHUNK) {
      const data = await backendInvoke<string>('remote_project_read_chunk', { uploadId: packed.uploadId, offset, length: CHUNK });
      path = await invoke<string>('project_sync_write_chunk', { path, data });
      onProgress(offset + CHUNK, packed.size);
    }
    const applied = await invoke<Applied>('project_sync_apply', {
      path,
      from: boxFolderName(server),
      branch: packed.branch,
      ...(copy
        ? { root: copy.local, syncedHead: copy.head, syncedTree: copy.tree }
        : { parent, name: boxFolderName(remote), prefix: packed.prefix, originUrl: packed.originUrl }),
    });
    if (applied.savedBranch) throw new Error(conflict('The copy on this computer', `The work from ${server}`, applied.savedBranch));
    if (applied.warnings?.length) showToast(applied.warnings.join(' '), 'warning', 12_000);
    return { packed, path: applied.path };
  } finally {
    void backendInvoke('remote_project_discard', { uploadId: packed.uploadId }).catch(() => {});
    if (path) void invoke('project_send_cleanup', { path }).catch(() => {});
  }
}

/** Continue a chat on a server, so it can go on with this computer off. */
export function moveChatToServer(recordId: string, connId: string): Promise<boolean> {
  return runMove(recordId, async (record) => {
    const conn = get(remoteConnections).find((c) => c.id === connId);
    if (!conn) throw new Error('That server is no longer saved.');
    if (machineMoveFor(record) !== 'to-server') throw new Error('This chat cannot be moved to a server.');
    showToast(`Moving the chat to ${conn.name}…`, 'info', 6000);
    const local = record.cwd;
    const project = (record.projectId && get(projects).get(record.projectId)?.root_path) || local;
    // Stopped while this computer is still the one in use, so nothing edits the
    // files while they are packed.
    await detachStructuredPaneForRecord(recordId);
    await connectTo(connId, conn.name);

    const copy = await liveCopy(connId, local);
    const { packed, path } = await sendProject(local, copy, conn.name, progress(`Sending the project to ${conn.name}:`));
    saveCopy({ connId, local, project, remote: path, head: packed.head, tree: packed.tree });
    // Before the agent starts, so it can run the project.
    const sent = copy ? [] : await offerPrivateFiles(local, path, conn.name);

    await openRemoteFolder(path);
    const projectId = get(activeProjectId);
    const opened = projectId ? get(projects).get(projectId) : undefined;
    if (!projectId || !opened) throw new Error(`The project is on ${conn.name}, but its folder could not be opened there.`);
    const error = await moveChatToProject(recordId, { id: projectId, name: opened.name, root_path: opened.root_path }, {
      machine: currentMachine(),
      // The server's own sign-in: accounts added here live in folders it does not have.
      accountId: null,
      accountLabel: null,
      notice: `Moved to ${conn.name}`,
    });
    if (error) throw new Error(error);
    showProjectListChat(projectId, recordId);
    // Started now, so a phone can carry on even if nothing more is typed here.
    const phoneReady = await ensureStandaloneRecordStarted(recordId)
      .then((pane) => structuredChatProvider(record.provider)?.get(pane)?.status === 'ready')
      .catch(() => false)
      .then(async (ready) => {
        if (!ready) return false;
        const { publishServerSnapshot } = await import('./phone-link');
        await publishServerSnapshot();
        return true;
      })
      .catch(() => false);
    const left = sent.length
      ? `${sent.join(', ')} went along; other files git ignores stayed on this computer.`
      : 'Files git ignores, such as .env, stayed on this computer.';
    return phoneReady
      ? `The chat now runs on ${conn.name}. You can close this computer and go on from your phone. ${left}`
      : `The chat is on ${conn.name}, but its agent has not started there yet. Check the chat before closing this computer. ${left}`;
  });
}

/** Bring a chat and its work back from the server it runs on. */
export function moveChatBack(recordId: string): Promise<boolean> {
  return runMove(recordId, async (record) => {
    const machine = record.machine;
    if (!machine || machineMoveFor(record) !== 'back') throw new Error('This chat already runs on this computer.');
    const name = get(remoteConnections).find((c) => c.id === machine.id)?.name ?? machine.name;

    let copy = projectCopies().find((c) => c.connId === machine.id && samePath(c.remote, record.cwd)) ?? null;
    if (copy && !await invoke<boolean>('project_sync_has_copy', { root: copy.local })) {
      forgetCopy(copy);
      copy = null;
    }
    let parent: string | null = null;
    if (!copy) {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const chosen = await open({ directory: true, multiple: false, title: 'Where should the project go on this computer?' });
      if (typeof chosen !== 'string') throw new Error('No folder was chosen, so the chat stays on the server.');
      parent = chosen;
    }
    showToast(`Bringing the chat back from ${name}…`, 'info', 6000);
    await connectTo(machine.id, name);
    // Ask before closing anything here: a phone may have started a turn.
    if (findPaneForRecord(recordId) === null && !await collectServerChat(recordId)) {
      throw new Error(`The agent is still working on ${name}. Move the chat when it has finished.`);
    }
    await detachStructuredPaneForRecord(recordId);

    const { packed, path } = await fetchProject(record.cwd, copy, parent, name, progress(`Getting the project from ${name}:`));
    const project = copy?.project ?? path;
    saveCopy({ connId: machine.id, local: path, project, remote: record.cwd, head: packed.head, tree: packed.tree });

    await disconnectRemote();
    const open = () => [...get(projects).values()].find((p) => !p.id.startsWith('remote:') && samePath(p.root_path, project));
    if (get(activeProjectId) !== open()?.id || !open()) await openProjectByPath(project);
    const opened = open();
    if (!opened) throw new Error(`The work is back in ${path}, but the project could not be opened.`);
    const account = activeAccount(get(accountsState), record.provider);
    const error = await moveChatToProject(recordId, { id: opened.id, name: opened.name, root_path: path }, {
      machine: null,
      accountId: account?.id ?? null,
      accountLabel: account?.label ?? null,
      notice: 'Moved back to this computer',
    });
    if (error) throw new Error(error);
    showProjectListChat(opened.id, recordId);
    return `The chat is back on this computer, in ${path}. The copy on ${name} is still there. Files git ignores stayed on ${name}.`;
  });
}
