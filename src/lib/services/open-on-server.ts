/**
 * Open a project on a server from this computer: find the server's copy, or
 * send one, then switch the app to it. Nothing is sent or changed on the server
 * without a yes, and two copies that both changed are never merged here.
 */
import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import { showToast } from '$lib/stores/notification';
import { activeRemoteId, remoteConnections } from '$lib/stores/remoteWorkspace';
import { askServerQuestion, forgetServerProject, type ServerProject } from '$lib/stores/serverProjects';
import { openRemoteFolder } from '$lib/stores/workspace';
import { backendInvoke } from './backend';
import { connectTo, liveCopy, messageOf, moving, progress, returnTo, saveCopy, sendProject, type ProjectCopy } from './move-chat-machine';
import { offerPrivateFiles } from './private-files';

export interface CopyState {
  repo: string | null;
  prefix: string;
  head: string;
  tree: string;
  clean: boolean;
  contains: boolean;
}

const equal = (a: { head: string; tree: string }, b: { head: string; tree: string }) => a.head === b.head && a.tree === b.tree;

/**
 * How the copy here compares with the server's. `synced` is when they last
 * matched. `behind`: the server lacks work from here and can take it as is.
 */
export function compareCopies(here: CopyState, there: CopyState, synced: { head: string; tree: string } | null): 'same' | 'ahead' | 'behind' | 'both' {
  if (equal(here, there)) return 'same';
  if (synced && equal(here, synced)) return 'ahead';
  if (synced && equal(there, synced)) return 'behind';
  if (there.clean && here.contains) return 'behind';
  if (here.clean && there.contains) return 'ahead';
  return 'both';
}

/** Runs one switch at a time and goes back to where the app was if it does not finish. */
async function runOpen(work: () => Promise<boolean>, onError?: (message: string) => boolean): Promise<boolean> {
  if (moving.size) {
    showToast('Another move is still running. Wait for it to finish.', 'warning');
    return false;
  }
  const key = 'open-on-server';
  moving.add(key);
  const from = get(activeRemoteId);
  try {
    const opened = await work();
    if (!opened) await returnTo(from);
    return opened;
  } catch (error) {
    await returnTo(from).catch(() => {});
    if (!onError?.(messageOf(error))) showToast(messageOf(error), 'error', 15_000);
    return false;
  } finally {
    moving.delete(key);
  }
}

function serverNamed(connId: string): string {
  const conn = get(remoteConnections).find((c) => c.id === connId);
  if (!conn) throw new Error('That server is no longer saved.');
  return conn.name;
}

/** Connect and open a project that was open on a server before. */
export function openServerProject(entry: ServerProject): Promise<boolean> {
  return runOpen(async () => {
    const server = serverNamed(entry.connId);
    if (get(activeRemoteId) !== entry.connId) showToast(`Connecting to ${server}…`, 'info', 5000);
    await connectTo(entry.connId, server);
    await openRemoteFolder(entry.root);
    return true;
  }, (message) => {
    if (!/folder not found/i.test(message)) return false;
    showToast(`${entry.name} is no longer on the server.`, 'error', 15_000, false, {
      label: 'Remove from list',
      onClick: () => forgetServerProject(entry),
    });
    return true;
  });
}

/** The server's copy of a project that Spacron did not put there. Null: none. Undefined: the user cancelled. */
async function findCopy(here: CopyState, name: string, server: string): Promise<string | null | undefined> {
  if (!here.repo) return null;
  const found = await backendInvoke<string[]>('remote_project_find', { repo: here.repo });
  let top: string | null = found[0] ?? null;
  if (found.length > 1) {
    const { choice, option } = await askServerQuestion({
      title: `Which copy of ${name}?`,
      body: `${server} has more than one copy of this project.`,
      options: found,
      confirm: 'Open',
    });
    if (choice === 'cancel') return undefined;
    top = option ?? top;
  }
  return top && here.prefix ? `${top}/${here.prefix}` : top;
}

/** Open a project of this computer on a server, sending it first if the user agrees. */
export function openOnServer(root: string, name: string, connId: string): Promise<boolean> {
  return runOpen(async () => {
    const server = serverNamed(connId);
    showToast(`Opening ${name} on ${server}…`, 'info', 6000);
    const here = await invoke<CopyState>('project_sync_state', { root, commit: null });
    await connectTo(connId, server);

    const saved = await liveCopy(connId, root);
    const existing = saved?.remote ?? await findCopy(here, name, server);
    if (existing === undefined) return false;

    const send = async (copy: ProjectCopy | null) => {
      const { packed, path } = await sendProject(root, copy, server, progress(`Sending ${name} to ${server}:`));
      saveCopy({ connId, local: root, project: root, remote: path, head: packed.head, tree: packed.tree });
      return path;
    };

    let path = existing;
    if (path === null) {
      const { choice } = await askServerQuestion({
        title: `Send ${name} to ${server}?`,
        body: `${server} has no copy of this project. Spacron will send its Git history and your uncommitted changes. The copy on this computer stays as it is.`,
        confirm: 'Send and open',
      });
      if (choice !== 'confirm') return false;
      path = await send(null);
    } else {
      const there = await backendInvoke<CopyState>('remote_project_state', { path, commit: here.head });
      const mine = await invoke<CopyState>('project_sync_state', { root, commit: there.head });
      const relation = compareCopies(mine, there, saved);
      if (relation === 'behind') {
        const { choice } = await askServerQuestion({
          title: `Send your latest changes to ${server}?`,
          body: `The copy of ${name} on this computer has changes that ${server} does not have.`,
          confirm: 'Send and open',
          alternative: 'Open without sending',
        });
        if (choice === 'cancel') return false;
        if (choice === 'confirm') await send({ connId, local: root, project: root, remote: path, head: there.head, tree: there.tree });
      } else if (relation === 'both') {
        const { choice } = await askServerQuestion({
          title: 'Both copies have changed',
          body: `${name} has changes on this computer and different changes on ${server}. Opening it does not merge them. To bring them together, commit and push from one and pull on the other.`,
          confirm: `Open on ${server}`,
        });
        if (choice === 'cancel') return false;
      } else if (relation === 'same' || !saved) {
        // Remembered as matching here, so later moves use this copy instead of adding another.
        saveCopy({ connId, local: root, project: root, remote: path, head: mine.head, tree: mine.tree });
      }
    }
    if (!saved) await offerPrivateFiles(root, path, server);
    await openRemoteFolder(path);
    showToast(`${name} is open on ${server}. New chats and terminals here run there.`, 'success', 8000);
    return true;
  });
}
