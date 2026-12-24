/**
 * Links from this computer to saved servers: whether agents here may use agents
 * there. The backend holds the link's key and the server enforces the access
 * level; this only shows and changes it, and asks the user when a link is set
 * to ask first.
 *
 * Also links between two saved servers. Those live on the servers: the target
 * holds the access level and the requests waiting for an answer, so both are
 * read from it.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { get, writable } from '$lib/stores/storeCompat';
import { playNudge } from '$lib/services/nudge';
import { remoteConnections, type RemoteConnection } from '$lib/stores/remoteWorkspace';

export type LinkAccess = 'read' | 'ask' | 'full';

export interface MachineLinkRecord {
  /** The saved connection's id. */
  id: string;
  name: string;
  url: string;
  access: LinkAccess;
  /** The server's id for this link. */
  linkId?: string;
}

/** By saved connection id. */
export const machineLinks = writable<Record<string, MachineLinkRecord>>({});

export async function loadMachineLinks(): Promise<void> {
  const list = await invoke<MachineLinkRecord[]>('remote_link_list');
  machineLinks.set(Object.fromEntries((Array.isArray(list) ? list : []).map((l) => [l.id, l])));
}

/** Link, change what the link may do, or unlink (`null`). Returns a note for the user, if any. */
export async function setMachineLink(conn: RemoteConnection, linked: boolean, access: LinkAccess | null): Promise<string | null> {
  const { id, name, url } = conn;
  let note: string | null = null;
  if (access === null) {
    const told = await invoke<boolean>('remote_link_remove', { id });
    if (!told) note = 'Unlinked here. The server could not be reached, so it will drop its side after 30 days unused.';
  } else if (linked) {
    await invoke('remote_link_set_access', { id, access });
  } else {
    await invoke('remote_link_create', { id, name, url, access });
  }
  await loadMachineLinks();
  return note;
}

/** A link as the server it leads to lists it. */
export interface ServerLink {
  id: string;
  sourceId: string;
  sourceName: string;
  access: LinkAccess;
}

/** Links into each saved server from machines other than this one, by saved connection id. */
export const serverLinks = writable<Record<string, ServerLink[]>>({});

const serverCall = <T,>(conn: Pick<RemoteConnection, 'id' | 'url'>, cmd: string, args: Record<string, unknown> = {}) =>
  invoke<T>('remote_link_server_call', { id: conn.id, url: conn.url, cmd, args });

/** Read who may use a server, and any request there that waits for the user. */
export async function loadServerLinks(conn: Pick<RemoteConnection, 'id' | 'url'>): Promise<void> {
  const list = await serverCall<{ links?: ServerLink[]; requests?: WaitingRequest[] }>(conn, 'link_list');
  const own = get(machineLinks)[conn.id]?.linkId;
  const links = (list?.links ?? []).filter((l) => l.id !== own);
  serverLinks.update((all) => ({ ...all, [conn.id]: links }));
  watchForRequests(conn.id, links.some((l) => l.access === 'ask'));
  showRequests(conn.id, list?.requests ?? []);
}

/** Let agents on `source` use `target`, change how, or stop it (`null`). Returns a note for the user, if any. */
export async function setServerLink(
  source: RemoteConnection,
  target: RemoteConnection,
  link: ServerLink | undefined,
  access: LinkAccess | null,
  targetMachineId: string,
): Promise<string | null> {
  let note: string | null = null;
  if (access === null) {
    if (link) await serverCall(target, 'link_revoke', { id: link.id });
    try {
      await serverCall(source, 'link_forget', { machineId: targetMachineId });
    } catch {
      note = `Ended. ${source.name} could not be told, so agents there may still try and will be refused.`;
    }
  } else if (link) {
    await serverCall(target, 'link_set_access', { id: link.id, access });
  } else {
    await invoke('remote_link_servers', {
      sourceId: source.id,
      sourceUrl: source.url,
      targetId: target.id,
      targetName: target.name,
      targetUrl: target.url,
      ...(target.linkUrl ? { targetLinkUrl: target.linkUrl } : {}),
      access,
    });
  }
  await loadServerLinks(target);
  return note;
}

/** End a link from a machine that is not saved here. */
export async function endServerLink(target: RemoteConnection, link: ServerLink): Promise<void> {
  await serverCall(target, 'link_revoke', { id: link.id });
  await loadServerLinks(target);
}

/** Mirrors `link:approval-request` from `remote_link.rs`. */
export interface LinkApproval {
  requestId: string;
  machine: string;
  folder: string | null;
  agent: string | null;
  /** Set when an existing worker is being sent back. */
  handle: string | null;
  preset: string | null;
  workspace: string | null;
  /** The agent's own words. Untrusted: render as text, never markup. */
  text: string | null;
  /** For a request between two servers: the asking machine, and the saved server to answer on. */
  from?: string;
  serverId?: string;
}

interface WaitingRequest extends Omit<LinkApproval, 'requestId' | 'machine' | 'from' | 'serverId'> {
  id: string;
  sourceName: string;
}

/** Oldest first. The dialog shows the head. */
export const linkApprovals = writable<LinkApproval[]>([]);

const drop = (requestId: string) => linkApprovals.update((list) => list.filter((r) => r.requestId !== requestId));

/** Answered here, but the server may not have heard yet. */
const answered = new Set<string>();

function showRequests(serverId: string, waiting: WaitingRequest[]): void {
  const machine = get(remoteConnections).find((c) => c.id === serverId)?.name ?? 'a server';
  const now = new Map(waiting.filter((r) => !answered.has(r.id)).map((r) => [r.id, r]));
  const shown = get(linkApprovals);
  const known = new Set(shown.map((r) => r.requestId));
  const fresh = [...now.values()].filter((r) => !known.has(r.id));
  // One that is gone was answered elsewhere, taken back, or ran out.
  const kept = shown.filter((r) => r.serverId !== serverId || now.has(r.requestId));
  if (!fresh.length && kept.length === shown.length) return;
  linkApprovals.set([
    ...kept,
    ...fresh.map(({ id, sourceName, ...rest }) => ({ ...rest, requestId: id, machine, from: sourceName, serverId })),
  ]);
  if (fresh.length) playNudge('blocked');
}

/** Servers with a link that asks first. Remembered, so no other server is ever contacted for this. */
const ASKING_KEY = 'spacron_asking_servers';
const POLL_MS = 5_000;
const OFFLINE_POLL_MS = 30_000;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function askingServers(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(ASKING_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function watchForRequests(id: string, asks: boolean): void {
  const before = askingServers();
  if (asks !== before.includes(id)) {
    try {
      localStorage.setItem(ASKING_KEY, JSON.stringify(asks ? [...before, id] : before.filter((x) => x !== id)));
    } catch {
      /* asked again when the settings are next opened */
    }
  }
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (asks) timers.set(id, setTimeout(() => void poll(id), POLL_MS));
}

async function poll(id: string): Promise<void> {
  const conn = get(remoteConnections).find((c) => c.id === id);
  if (!conn) {
    watchForRequests(id, false);
    showRequests(id, []);
    return;
  }
  try {
    await loadServerLinks(conn);
  } catch {
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(() => void poll(id), OFFLINE_POLL_MS));
  }
}

let started = false;

export function initMachineLinks(): void {
  if (started) return;
  started = true;
  const failed = (e: unknown) => console.error('[machine-links] Failed to listen for requests:', e);
  listen<LinkApproval>('link:approval-request', ({ payload }) => {
    linkApprovals.update((list) => [...list, payload]);
    playNudge('blocked');
  }).catch(failed);
  // Answered, or the agent's wait ran out.
  listen<{ requestId: string }>('link:approval-closed', ({ payload }) => drop(payload.requestId)).catch(failed);
  if (askingServers().length) {
    // This computer's own links first, so they are not taken for another machine's.
    void loadMachineLinks()
      .catch(failed)
      .then(() => askingServers().forEach((id) => void poll(id)));
  }
}

export function answerLinkApproval(requestId: string, allow: boolean): void {
  const server = get(linkApprovals).find((r) => r.requestId === requestId)?.serverId;
  drop(requestId);
  if (server) {
    const conn = get(remoteConnections).find((c) => c.id === server);
    if (!conn) return;
    answered.add(requestId);
    serverCall(conn, 'link_request_answer', { id: requestId, allow }).catch((e) => {
      // Shown again at the next poll if it is still waiting.
      answered.delete(requestId);
      console.error('[machine-links] Failed to answer a request:', e);
    });
    return;
  }
  invoke('remote_link_answer', { requestId, allow }).catch((e) => {
    console.error('[machine-links] Failed to answer a request:', e);
  });
}
