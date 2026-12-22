import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';

const mockCheck = vi.hoisted(() => vi.fn());
const mockRelaunch = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: mockCheck,
}));

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: mockRelaunch,
}));

import { startAppUpdateChecks, useUpdaterStore } from './zustand/updater';
import { checkForUpdate, installUpdate, pendingUpdate, updateChecking, updateDownloading, updateProgress } from './updater';

describe('Updater Store & Sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUpdaterStore.setState({
      pendingUpdate: null,
      updateChecking: false,
      updateDownloading: false,
      updateProgress: 0,
      updateDownloaded: false,
      installOnLaunch: null,
    });
  });

  it('checks on reconnect and removes the listener on shutdown', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', new EventTarget());
    mockCheck.mockResolvedValue(null);
    const stop = startAppUpdateChecks();
    try {
      await vi.advanceTimersByTimeAsync(2100);
      expect(mockCheck).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      expect(mockCheck).toHaveBeenCalledTimes(2);
      stop();
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(120000);
      expect(mockCheck).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('initially has null pendingUpdate and false states', () => {
    expect(get(pendingUpdate)).toBeNull();
    expect(get(updateChecking)).toBe(false);
    expect(get(updateDownloading)).toBe(false);
    expect(get(updateProgress)).toBe(0);
  });

  it('checks for update and sets state if update is available', async () => {
    const mockUpdate = {
      available: true,
      version: '1.2.3',
      body: 'New features and improvements',
    };
    mockCheck.mockResolvedValue(mockUpdate);

    const checkPromise = checkForUpdate();
    expect(get(updateChecking)).toBe(true);

    await checkPromise;

    expect(get(updateChecking)).toBe(false);
    expect(get(pendingUpdate)).toEqual({
      version: '1.2.3',
      body: 'New features and improvements',
    });
  });

  it('checks for update and sets null if no update is available', async () => {
    mockCheck.mockResolvedValue(null);

    await checkForUpdate();

    expect(get(pendingUpdate)).toBeNull();
  });

  it('downloads and installs update then relaunches app', async () => {
    const mockDownload = vi.fn(async (cb) => {
      // Simulate download progress events asynchronously
      cb({ event: 'Started', data: { contentLength: 100 } });
      await new Promise((r) => setTimeout(r, 10));
      cb({ event: 'Progress', data: { chunkLength: 50 } });
      await new Promise((r) => setTimeout(r, 10));
      cb({ event: 'Progress', data: { chunkLength: 50 } });
      await new Promise((r) => setTimeout(r, 10));
      cb({ event: 'Finished' });
    });

    const mockInstall = vi.fn();
    const mockUpdate = {
      available: true,
      version: '1.2.3',
      body: 'Notes',
      download: mockDownload,
      install: mockInstall,
    };
    mockCheck.mockResolvedValue(mockUpdate);

    // Call check first to cache the update object
    await checkForUpdate();

    const installPromise = installUpdate();
    
    // Wait a short time for the async download to start and set downloading to true
    await new Promise((resolve) => setTimeout(resolve, 5));
    
    expect(get(updateDownloading)).toBe(true);

    await installPromise;

    expect(get(updateDownloading)).toBe(false);
    expect(get(updateProgress)).toBe(100);
    expect(mockDownload).toHaveBeenCalled();
    expect(mockInstall).toHaveBeenCalled();
    expect(mockRelaunch).toHaveBeenCalled();
  });

  it('tracks Electron progress before the download finishes', async () => {
    const download = vi.fn(async (cb) => {
      cb({ event: 'Started', data: {} });
      cb({ event: 'Progress', data: { chunkLength: 10, contentLength: 100, percent: 40.5 } });
      expect(get(updateDownloading)).toBe(true);
      expect(get(updateProgress)).toBe(40);
      cb({ event: 'Finished' });
    });
    mockCheck.mockResolvedValue({ available: true, version: '1.2.3', download });
    await checkForUpdate();

    await useUpdaterStore.getState().downloadUpdate();
    expect(get(updateProgress)).toBe(100);
  });

  it('downloads without installing, and then leaves the downloaded update alone', async () => {
    const install = vi.fn();
    const download = vi.fn(async () => {});
    mockCheck.mockResolvedValue({ available: true, version: '1.2.3', body: null, download, install });
    await checkForUpdate();

    await useUpdaterStore.getState().downloadUpdate();
    expect(useUpdaterStore.getState().updateDownloaded).toBe(true);
    expect(install).not.toHaveBeenCalled();
    expect(mockRelaunch).not.toHaveBeenCalled();

    // A later background check must not swap out the downloaded update.
    await checkForUpdate();
    expect(mockCheck).toHaveBeenCalledTimes(1);

    useUpdaterStore.getState().installOnNextLaunch();
    expect(useUpdaterStore.getState().installOnLaunch).toBe('1.2.3');
    expect(install).not.toHaveBeenCalled();
  });
});
