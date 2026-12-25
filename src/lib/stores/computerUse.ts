/**
 * Computer use (docs/computer-use.md): the frontend half of the permission
 * model. Rust owns the tools, the grants, the lease and the never-targetable
 * rules; this module only
 *
 *   1. pushes the user's `Allow computer use` switch and blocked-apps list to
 *      the MCP server,
 *   2. queues the server's "may this agent see / control …?" requests for the
 *      dialog (`DesktopGrantHost`) and sends back the answer,
 *   3. turns the server's notices (e.g. "stopped by the shortcut") into toasts,
 *   4. reads grants and recent activity for Settings.
 *
 * The agent's tool call is blocked on that answer, so every request must end in
 * a response — even when the dialog is dismissed — or it would sit until the
 * server's two-minute timeout.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { get, writable } from './storeCompat';
import { computerUse, computerUseBlockedApps } from './settings';
import { playNudge } from '$lib/services/nudge';
import { showToast } from './notification';
import { setDesktopToolsAvailable } from '$lib/services/orchestrator/brain-tools';

/** Mirrors `desktop::GrantRequest` in Rust (camelCase over the wire). */
export interface DesktopGrantRequest {
  requestId: string;
  /** Set when a CLI agent asks. */
  sessionId: number | null;
  /** Set when the in-app chat asks; its grants end with the turn. */
  chatId: string | null;
  agentName: string | null;
  kind: 'window_list' | 'window' | 'control' | 'confirm';
  windowTitle: string | null;
  process: string | null;
  /** The agent's own words. Untrusted: render as quoted text, never markup. */
  reason: string;
  /** For `confirm`, the exact risky action Spacron paused before running. */
  action?: string;
  /** A `confirm` about money, a password or account access: only the user answers it. */
  sensitive?: boolean;
}

/** Oldest first. The dialog shows the head. */
export const desktopGrantQueue = writable<DesktopGrantRequest[]>([]);

/** Bumps whenever the user triggers the global stop shortcut (Ctrl+Alt+Esc or Escape twice). */
export const desktopStopCounter = writable(0);

let initialized = false;

export function initComputerUse(): void {
  if (initialized) return;
  initialized = true;

  // Fires immediately on subscribe, so this is also the startup push: the
  // server boots with the switch off and learns the saved value here.
  // The chat's tools follow the same switch, and only where the platform can
  // actually do it; until that is known they stay off.
  let supported = false;
  void computerUseSupported().then((ok) => {
    supported = ok;
    setDesktopToolsAvailable(ok && get(computerUse) === true);
  });

  computerUse.subscribe((on) => {
    invoke('mcp_set_computer_use', { enabled: on === true }).catch((e) => {
      console.error('[computer-use] Failed to publish the setting to the MCP server:', e);
    });
    setDesktopToolsAvailable(supported && on === true);
    // Rust declines every open request when the switch goes off; drop the
    // cards too so the dialog does not ask about something already refused.
    if (on !== true) desktopGrantQueue.set([]);
  });

  computerUseBlockedApps.subscribe((apps) => {
    invoke('mcp_desktop_set_blocked_apps', { apps: Array.isArray(apps) ? apps : [] }).catch((e) => {
      console.error('[computer-use] Failed to publish blocked apps:', e);
    });
  });

  // "Stopped by the shortcut", "the shortcut could not be registered", …
  listen<string>('mcp:desktop-notice', (event) => {
    showToast(event.payload, 'info', 6000);
  }).catch((e) => {
    console.error('[computer-use] Failed to listen for notices:', e);
  });

  // Global stop shortcut (Ctrl+Alt+Esc or pressing Escape twice while controlled).
  listen('mcp:desktop-stopped', () => {
    desktopStopCounter.update((count) => count + 1);
  }).catch((e) => {
    console.error('[computer-use] Failed to listen for stop shortcut:', e);
  });

  listen<DesktopGrantRequest>('mcp:desktop-grant-request', (event) => {
    desktopGrantQueue.update((queue) => [...queue, event.payload]);
    // The agent is waiting on the user; the same soft cue as any other
    // "needs you" moment rather than anything louder. Not when the computer
    // agent's full access just answered it (`agent-pill.ts`).
    queueMicrotask(() => {
      if (get(desktopGrantQueue).some((r) => r.requestId === event.payload.requestId)) playNudge('blocked');
    });
  }).catch((e) => {
    console.error('[computer-use] Failed to listen for grant requests:', e);
  });
}

/**
 * Lighter startup for the hidden Dash engine page (`dash.html`): listens only
 * for its own routed permission requests and global stop shortcut, without
 * pushing MCP settings or raising main-window toasts (main owns both).
 */
export function initComputerUseForDash(): void {
  if (initialized) return;
  initialized = true;

  let supported = false;
  void computerUseSupported().then((ok) => {
    supported = ok;
    setDesktopToolsAvailable(ok && get(computerUse) === true);
  });

  computerUse.subscribe((on) => {
    setDesktopToolsAvailable(supported && on === true);
    if (on !== true) desktopGrantQueue.set([]);
  });

  listen('mcp:desktop-stopped', () => {
    desktopStopCounter.update((count) => count + 1);
  }).catch((e) => {
    console.error('[computer-use] Failed to listen for stop shortcut:', e);
  });

  listen<DesktopGrantRequest>('mcp:desktop-grant-request', (event) => {
    desktopGrantQueue.update((queue) => [...queue, event.payload]);
    queueMicrotask(() => {
      if (get(desktopGrantQueue).some((r) => r.requestId === event.payload.requestId)) playNudge('blocked');
    });
  }).catch((e) => {
    console.error('[computer-use] Failed to listen for grant requests:', e);
  });
}

/** Answer one request and take it off the queue. */
export function answerDesktopGrant(requestId: string, allow: boolean): void {
  desktopGrantQueue.update((queue) => queue.filter((r) => r.requestId !== requestId));
  invoke('mcp_desktop_grant_respond', { requestId, allow }).catch((e) => {
    console.error('[computer-use] Failed to answer a grant request:', e);
  });
}

/** Whether this computer can do computer use at all: Windows, macOS, and Linux on an X11 session. */
export async function computerUseSupported(): Promise<boolean> {
  try {
    return (await invoke<boolean>('mcp_computer_use_supported')) === true;
  } catch {
    return false;
  }
}

export interface DesktopGrant {
  /** Opaque; pass to `revokeDesktopGrant`. */
  caller: string;
  agent: string;
  kind: 'window_list' | 'window' | 'control';
  target: string;
}

export interface DesktopActivityEntry {
  atMs: number;
  agent: string;
  tool: string;
  window: string;
  process: string;
  detail: string;
  ok: boolean;
}

export async function fetchDesktopGrants(): Promise<DesktopGrant[]> {
  try {
    return await invoke<DesktopGrant[]>('mcp_desktop_grants');
  } catch {
    return [];
  }
}

export async function revokeDesktopGrant(caller: string): Promise<void> {
  await invoke('mcp_desktop_revoke', { caller }).catch((e) => {
    console.error('[computer-use] Failed to revoke:', e);
  });
}

export async function fetchDesktopActivity(): Promise<{ entries: DesktopActivityEntry[]; logPath: string | null }> {
  try {
    return await invoke('mcp_desktop_activity');
  } catch {
    return { entries: [], logPath: null };
  }
}
