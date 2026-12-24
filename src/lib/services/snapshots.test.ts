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
  snapshotToDraw,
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
  chatSnapshotSettings.set({ ...DEFAULT_CHAT_SNAPSHOT_SETTINGS, sound: false, flash: false, draw: false });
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

  it('sends an area to the chat, with the drawing when there is one', async () => {
    chatSnapshotSettings.set({ ...get(chatSnapshotSettings), target: 'area', draw: true });
    activeSessionId.set(77);
    const area = { ...sampleSnapshot, appName: '', title: 'Part of the screen', uiText: null };
    vi.mocked(invoke).mockResolvedValueOnce(area).mockResolvedValueOnce({ ...area, path: 'drawn.png', name: 'drawn.png' });
    const capture = vi.fn(async () => ({ pngBase64: 'AREA', cropped: true }));
    window.__spacronBridge = { snapshot: { capture } } as never;

    const pending = captureDesktopSnapshot();
    await vi.waitFor(() => expect(get(snapshotToDraw)).not.toBeNull());
    expect(get(terminalChatInputRequest)).toBeNull();
    get(snapshotToDraw)!.finish({ png: 'DRAWN' });
    await pending;

    expect(capture).toHaveBeenCalledWith('area');
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ['desktop_snapshot_save', { pngBase64: 'AREA', title: 'Part of the screen' }],
      ['desktop_snapshot_save', { pngBase64: 'DRAWN', title: 'Part of the screen' }],
    ]);
    expect(get(terminalChatInputRequest)).toMatchObject({ sessionId: 77, image: { path: 'drawn.png' } });
    expect(get(terminalChatInputRequest)?.text).toContain('with my drawing on it');
    expect(get(snapshotToDraw)).toBeNull();
  });

  it('adds nothing when the box or the drawing is cancelled', async () => {
    activeSessionId.set(77);
    chatSnapshotSettings.set({ ...get(chatSnapshotSettings), target: 'screen', draw: true });
    const capture = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ pngBase64: 'X', cropped: false });
    window.__spacronBridge = { snapshot: { capture } } as never;
    expect(await captureDesktopSnapshot()).toBeNull();
    expect(invoke).not.toHaveBeenCalled();

    vi.mocked(invoke).mockResolvedValue(sampleSnapshot);
    const pending = captureDesktopSnapshot();
    await vi.waitFor(() => expect(get(snapshotToDraw)).not.toBeNull());
    get(snapshotToDraw)!.finish(null);
    expect(await pending).toBeNull();
    expect(get(terminalChatInputRequest)).toBeNull();
  });

  it('syncs shortcut registration with Electron and surfaces conflicts', async () => {
    const setSnapshot = vi.fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'Shortcut already in use.' })
      .mockResolvedValueOnce({ ok: true });
    window.__spacronBridge = { shortcuts: { setSnapshot } } as never;

    const ok = await syncSnapshotShortcut({ ...DEFAULT_CHAT_SNAPSHOT_SETTINGS, enabled: true, shortcut: 'Alt+Shift+P' });
    expect(ok.ok).toBe(true);
    expect(setSnapshot).toHaveBeenCalledWith('Alt+Shift+P');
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
