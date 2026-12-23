// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
});

import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import { activeSessionId, terminalChatInputRequest } from '$lib/stores/terminal';
import { chatSnapshotSettings, DEFAULT_CHAT_SNAPSHOT_SETTINGS } from '$lib/stores/chatViewSettings';
import {
  __resetSnapshotsForTests,
  captureDesktopSnapshot,
  formatAcceleratorFromKeyboardEvent,
  formatSnapshotContext,
  snapshotRegistrationError,
  syncSnapshotShortcut,
  type DesktopSnapshotResult,
} from './snapshots';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('$lib/stores/notification', () => ({
  showToast: vi.fn(),
}));

const sampleSnapshot: DesktopSnapshotResult = {
  path: 'C:/Users/me/AppData/Local/spacron/snapshots/snapshot-chrome-123.png',
  name: 'snapshot-chrome-123.png',
  dataUrl: 'data:image/png;base64,AAAA',
  title: 'GitHub — Pull Request #42',
  appName: 'chrome',
  width: 1280,
  height: 720,
  uiText: 'Window "GitHub — Pull Request #42"\n  Button "Merge pull request"',
  uiTextTruncated: false,
};

beforeEach(() => {
  __resetSnapshotsForTests();
  chatSnapshotSettings.set({ ...DEFAULT_CHAT_SNAPSHOT_SETTINGS, sound: false, flash: false });
  terminalChatInputRequest.set(null);
  activeSessionId.set(null);
  vi.clearAllMocks();
});

afterEach(() => {
  delete window.__spacronBridge;
});

describe('SnapShots service', () => {
  it('formats snapshot context with and without UI text', () => {
    const withUi = formatSnapshotContext(sampleSnapshot);
    expect(withUi).toContain('[SnapShot: chrome — GitHub — Pull Request #42 (1280×720)]');
    expect(withUi).toContain('<snapshot-ui>');
    expect(withUi).toContain('Button "Merge pull request"');

    const withoutUi = formatSnapshotContext({ ...sampleSnapshot, uiText: null });
    expect(withoutUi).toBe('[SnapShot: chrome — GitHub — Pull Request #42 (1280×720)]');

    const truncated = formatSnapshotContext({ ...sampleSnapshot, uiTextTruncated: true });
    expect(truncated).toContain('(UI text truncated)');
  });

  it('converts keyboard events into valid Electron accelerators', () => {
    expect(formatAcceleratorFromKeyboardEvent({
      key: 's', code: 'KeyS', ctrlKey: false, metaKey: false, altKey: true, shiftKey: true,
    })).toBe('Alt+Shift+S');

    expect(formatAcceleratorFromKeyboardEvent({
      key: 'k', code: 'KeyK', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true,
    })).toBe('CommandOrControl+Shift+K');

    expect(formatAcceleratorFromKeyboardEvent({
      key: 'F8', code: 'F8', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    })).toBe('F8');

    // Bare keys and lone modifiers are rejected so normal typing is never captured
    expect(formatAcceleratorFromKeyboardEvent({
      key: 'a', code: 'KeyA', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    })).toBeNull();
    expect(formatAcceleratorFromKeyboardEvent({
      key: 'Shift', code: 'ShiftLeft', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true,
    })).toBeNull();
  });

  it('captures the foreground window, attaches it to the active chat composer, and focuses Spacron', async () => {
    vi.mocked(invoke).mockResolvedValue(sampleSnapshot);
    activeSessionId.set(77);
    const isMinimized = vi.fn(async () => false);
    const show = vi.fn(async () => {});
    const setFocus = vi.fn(async () => {});
    window.__spacronBridge = {
      window: { isMinimized, show, setFocus },
    } as never;

    const result = await captureDesktopSnapshot();
    expect(result).toEqual(sampleSnapshot);
    expect(invoke).toHaveBeenCalledWith('desktop_snapshot_foreground', { includeAppText: true });

    const req = get(terminalChatInputRequest);
    expect(req).not.toBeNull();
    expect(req?.sessionId).toBe(77);
    expect(req?.text).toContain('GitHub — Pull Request #42');
    expect(req?.image).toEqual({
      path: sampleSnapshot.path,
      name: sampleSnapshot.name,
      dataUrl: sampleSnapshot.dataUrl,
    });
    expect(show).toHaveBeenCalledTimes(1);
    expect(setFocus).toHaveBeenCalledTimes(1);
  });

  it('syncs shortcut registration with Electron and surfaces conflicts', async () => {
    const setSnapshot = vi.fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'Shortcut already in use.' })
      .mockResolvedValueOnce({ ok: true });
    window.__spacronBridge = { shortcuts: { setSnapshot } } as never;

    const ok = await syncSnapshotShortcut({ ...DEFAULT_CHAT_SNAPSHOT_SETTINGS, enabled: true, shortcut: 'Alt+Shift+S' });
    expect(ok.ok).toBe(true);
    expect(setSnapshot).toHaveBeenCalledWith('Alt+Shift+S');
    expect(get(snapshotRegistrationError)).toBeNull();

    const conflict = await syncSnapshotShortcut({ ...DEFAULT_CHAT_SNAPSHOT_SETTINGS, enabled: true, shortcut: 'F8' });
    expect(conflict.ok).toBe(false);
    expect(get(snapshotRegistrationError)).toBe('Shortcut already in use.');

    const disabled = await syncSnapshotShortcut({ ...DEFAULT_CHAT_SNAPSHOT_SETTINGS, enabled: false, shortcut: 'F8' });
    expect(disabled.ok).toBe(true);
    expect(setSnapshot).toHaveBeenLastCalledWith(null);
    expect(get(snapshotRegistrationError)).toBeNull();
  });
});
