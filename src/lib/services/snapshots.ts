import { invoke } from '@tauri-apps/api/core';
import { get, writable } from '$lib/stores/storeCompat';
import { getElectronBridge } from '$lib/platform/bridge';
import { chatSnapshotSettings, type ChatSnapshotSettings, type ChatSnapshotTarget } from '$lib/stores/chatViewSettings';
import {
  activeSessionId,
  devActiveSessionId,
  manualPromptTargetId,
  requestTerminalChatInput,
} from '$lib/stores/terminal';
import { chatScope, projectListChat, selectedStandaloneChatId } from '$lib/stores/chatNavigation';
import { findPaneForRecord } from '$lib/services/structured-chat/session-store';
import { getActiveAgentTargets } from '$lib/services/agent-target';
import { showToast } from '$lib/stores/notification';

export interface DesktopSnapshotResult {
  path: string;
  name: string;
  dataUrl: string;
  title: string;
  appName: string;
  width: number;
  height: number;
  uiText: string | null;
  uiTextTruncated: boolean;
}

/** Last error returned when registering the global SnapShots hotkey, if any. */
export const snapshotRegistrationError = writable<string | null>(null);

/** True while a desktop SnapShot capture is in flight. */
export const snapshotCapturing = writable<boolean>(false);

/** A SnapShot open for drawing. `finish(null)` drops it. */
export interface PendingSnapshotDrawing {
  snapshot: DesktopSnapshotResult;
  finish: (result: { png: string | null } | null) => void;
}
export const snapshotToDraw = writable<PendingSnapshotDrawing | null>(null);

let initialized = false;
let lastSyncedAccelerator: string | null | undefined;

/** Build the text block pasted alongside the SnapShot image in the chat composer. */
export function formatSnapshotContext(snapshot: DesktopSnapshotResult, drawn = false): string {
  const label = [snapshot.appName?.trim(), snapshot.title?.trim()].filter(Boolean).join(' — ') || 'Desktop window';
  const header = `[SnapShot: ${label} (${snapshot.width}×${snapshot.height})${drawn ? ', with my drawing on it' : ''}]`;
  const uiText = snapshot.uiText?.trim();
  if (!uiText) return header;
  const note = snapshot.uiTextTruncated ? '\n(UI text truncated)' : '';
  return `${header}\n<snapshot-ui>\n${uiText}${note}\n</snapshot-ui>`;
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']);

/** Convert a keydown event from a shortcut recorder into an Electron accelerator. */
export function formatAcceleratorFromKeyboardEvent(event: {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('CommandOrControl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');

  let key = event.key;
  if (/^F([1-9]|1[0-2])$/i.test(key)) {
    key = key.toUpperCase();
  } else if (key === ' ') {
    key = 'Space';
  } else if (key.length === 1 && /[a-z0-9]/i.test(key)) {
    key = key.toUpperCase();
  } else if (event.code?.startsWith('Key') && event.code.length === 4) {
    key = event.code.slice(3).toUpperCase();
  } else if (event.code?.startsWith('Digit') && event.code.length === 6) {
    key = event.code.slice(5);
  } else if (['Escape', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'Up', 'Down', 'Left', 'Right'].includes(key)) {
    // Allowed named keys as-is.
  } else if (key.startsWith('Arrow')) {
    key = key.slice(5);
  } else {
    return null;
  }

  // Require at least one modifier unless it's a function key (F1-F12) so normal typing isn't stolen.
  if (parts.length === 0 && !/^F([1-9]|1[0-2])$/.test(key)) return null;
  parts.push(key);
  return parts.join('+');
}

/** Find whichever chat pane is currently active so the SnapShot attaches right into its composer. */
export function resolveSnapshotTargetSessionId(): number | null {
  const projectRecord = get(projectListChat)?.recordId;
  if (projectRecord) {
    const pane = findPaneForRecord(projectRecord);
    if (pane !== null) return pane;
  }
  if (get(chatScope) === 'standalone') {
    const standaloneRecord = get(selectedStandaloneChatId);
    if (standaloneRecord) {
      const pane = findPaneForRecord(standaloneRecord);
      if (pane !== null) return pane;
    }
  }
  const direct = get(manualPromptTargetId) ?? get(activeSessionId) ?? get(devActiveSessionId);
  if (direct !== null) return direct;
  return getActiveAgentTargets()[0]?.sessionId ?? null;
}

function playShutterSound(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1100, now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.055);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
    window.setTimeout(() => { void ctx.close().catch(() => {}); }, 150);
  } catch {
    // Audio unavailable or blocked in headless environment.
  }
}

function showCaptureFlash(): void {
  try {
    if (typeof document === 'undefined' || !document.body) return;
    const overlay = document.createElement('div');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText = [
      'position:fixed',
      'inset:0',
      'pointer-events:none',
      'z-index:99999',
      'box-shadow:inset 0 0 0 4px var(--accent, #6366f1), inset 0 0 36px color-mix(in srgb, var(--accent, #6366f1) 35%, transparent)',
      'background:rgba(255,255,255,0.08)',
      'opacity:1',
      'transition:opacity 240ms ease-out',
    ].join(';');
    document.body.appendChild(overlay);
    requestAnimationFrame(() => {
      overlay.style.opacity = '0';
    });
    window.setTimeout(() => overlay.remove(), 280);
  } catch {
    // Non-DOM environment.
  }
}

export async function syncSnapshotShortcut(settings: ChatSnapshotSettings): Promise<{ ok: boolean; error?: string }> {
  const bridge = getElectronBridge();
  const desired = settings.enabled ? settings.shortcut.trim() : null;
  if (!bridge?.shortcuts?.setSnapshot) {
    snapshotRegistrationError.set(null);
    return { ok: true };
  }
  if (desired === lastSyncedAccelerator && !get(snapshotRegistrationError)) {
    return { ok: true };
  }
  try {
    const result = await bridge.shortcuts.setSnapshot(desired);
    if (result?.ok) {
      lastSyncedAccelerator = desired;
      snapshotRegistrationError.set(null);
      return result;
    }
    const err = result?.error || 'Could not register SnapShot shortcut.';
    lastSyncedAccelerator = undefined;
    snapshotRegistrationError.set(err);
    return { ok: false, error: err };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    lastSyncedAccelerator = undefined;
    snapshotRegistrationError.set(message);
    return { ok: false, error: message };
  }
}

async function takeSnapshot(target: ChatSnapshotTarget, includeAppText: boolean): Promise<DesktopSnapshotResult | null> {
  if (target === 'window') {
    return invoke<DesktopSnapshotResult>('desktop_snapshot_foreground', { includeAppText });
  }
  const capture = getElectronBridge()?.snapshot?.capture;
  if (!capture) throw new Error('This needs the desktop app.');
  const shot = await capture(target);
  if (!shot) return null;
  return invoke<DesktopSnapshotResult>('desktop_snapshot_save', {
    pngBase64: shot.pngBase64,
    title: shot.cropped ? 'Part of the screen' : 'Whole screen',
  });
}

async function showSpacron(): Promise<void> {
  const bridge = getElectronBridge();
  if (!bridge?.window) return;
  try {
    if (await bridge.window.isMinimized()) await bridge.window.unminimize();
    await bridge.window.show();
    await bridge.window.setFocus();
  } catch {
    // Best-effort focus.
  }
}

function drawOnSnapshot(snapshot: DesktopSnapshotResult): Promise<{ png: string | null } | null> {
  return new Promise((resolve) => {
    snapshotToDraw.set({
      snapshot,
      finish: (result) => {
        snapshotToDraw.set(null);
        resolve(result);
      },
    });
  });
}

export async function captureDesktopSnapshot(opts?: {
  focusWindow?: boolean;
  includeAppText?: boolean;
}): Promise<DesktopSnapshotResult | null> {
  if (get(snapshotCapturing)) return null;
  snapshotCapturing.set(true);
  const settings = get(chatSnapshotSettings);
  const includeAppText = opts?.includeAppText ?? settings.includeAppText;
  try {
    let snapshot = await takeSnapshot(settings.target, includeAppText);
    if (!snapshot) return null;
    if (settings.sound) playShutterSound();

    let drawn = false;
    if (settings.draw) {
      await showSpacron();
      const result = await drawOnSnapshot(snapshot);
      if (!result) return null;
      if (result.png) {
        const saved = await invoke<DesktopSnapshotResult>('desktop_snapshot_save', { pngBase64: result.png, title: snapshot.title });
        snapshot = { ...snapshot, path: saved.path, name: saved.name, dataUrl: saved.dataUrl };
        drawn = true;
      }
    }

    const targetSessionId = resolveSnapshotTargetSessionId();
    const contextText = formatSnapshotContext(snapshot, drawn);
    if (targetSessionId !== null) {
      requestTerminalChatInput(targetSessionId, contextText, {
        path: snapshot.path,
        name: snapshot.name,
        dataUrl: snapshot.dataUrl,
      });
    }

    if (opts?.focusWindow !== false && !settings.draw) await showSpacron();

    if (settings.flash) showCaptureFlash();

    const label = [snapshot.appName, snapshot.title].filter(Boolean).join(' — ') || snapshot.name;
    if (targetSessionId !== null) {
      showToast(`SnapShot attached: ${label}`, 'info');
    } else {
      showToast(`SnapShot saved (${label}). Open a chat to attach it.`, 'info');
    }
    return snapshot;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    showToast(`SnapShot failed: ${message}`, 'error');
    return null;
  } finally {
    snapshotCapturing.set(false);
  }
}

/** Register the global SnapShots shortcut and listen for captures from Electron main. */
export function initSnapshots(): () => void {
  if (initialized) return () => {};
  initialized = true;
  const unsubSettings = chatSnapshotSettings.subscribe((settings) => {
    void syncSnapshotShortcut(settings);
  });
  const bridge = getElectronBridge();
  const unsubTrigger = bridge?.listen('snapshot:triggered', () => {
    void captureDesktopSnapshot();
  });
  return () => {
    initialized = false;
    lastSyncedAccelerator = undefined;
    unsubSettings();
    unsubTrigger?.();
  };
}

/** Test-only reset for module-level sync guards. */
export function __resetSnapshotsForTests(): void {
  initialized = false;
  lastSyncedAccelerator = undefined;
  snapshotRegistrationError.set(null);
  snapshotCapturing.set(false);
  snapshotToDraw.set(null);
}
