/**
 * Links from this computer to saved servers: whether agents here may use agents
 * there. The backend holds the link's key and the server enforces the access
 * level; this only shows and changes it, and asks the user when a link is set
 * to ask first.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { writable } from '$lib/stores/storeCompat';
import { playNudge } from '$lib/services/nudge';
import type { RemoteConnection } from '$lib/stores/remoteWorkspace';

export type LinkAccess = 'read' | 'ask' | 'full';

export interface MachineLinkRecord {
  /** The saved connection's id. */
  id: string;
  name: string;
  url: string;
  access: LinkAccess;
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
}

/** Oldest first. The dialog shows the head. */
export const linkApprovals = writable<LinkApproval[]>([]);

const drop = (requestId: string) => linkApprovals.update((list) => list.filter((r) => r.requestId !== requestId));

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
}

export function answerLinkApproval(requestId: string, allow: boolean): void {
  drop(requestId);
  invoke('remote_link_answer', { requestId, allow }).catch((e) => {
    console.error('[machine-links] Failed to answer a request:', e);
  });
}
