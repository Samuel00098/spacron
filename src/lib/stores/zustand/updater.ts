import { create } from 'zustand';
import type { Update } from '@tauri-apps/plugin-updater';
import { showToast } from '$lib/stores/notification';

export interface UpdateInfo {
  version: string;
  body: string | null;
}

interface UpdaterState {
  pendingUpdate: UpdateInfo | null;
  updateChecking: boolean;
  updateDownloading: boolean;
  updateProgress: number;
  /** The update is on disk and waiting to be installed. */
  updateDownloaded: boolean;
  /** The version chosen to install the next time Spacron opens. */
  installOnLaunch: string | null;
  checkForUpdate: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  /** Install the downloaded update and restart (downloading first if needed). */
  installUpdate: () => Promise<void>;
  installOnNextLaunch: () => void;
}

const INSTALL_ON_LAUNCH_KEY = 'spacron_install_update_on_launch';

function readDeferred(): string | null {
  try { return localStorage.getItem(INSTALL_ON_LAUNCH_KEY); } catch { return null; }
}

function writeDeferred(version: string | null) {
  try {
    if (version) localStorage.setItem(INSTALL_ON_LAUNCH_KEY, version);
    else localStorage.removeItem(INSTALL_ON_LAUNCH_KEY);
  } catch { /* the choice then only lasts until the app closes */ }
}

let cachedUpdate: Update | null = null;

export const useUpdaterStore = create<UpdaterState>((set, get) => ({
  pendingUpdate: null,
  updateChecking: false,
  updateDownloading: false,
  updateProgress: 0,
  updateDownloaded: false,
  installOnLaunch: readDeferred(),

  checkForUpdate: async () => {
    // A check mid-download, or after it, would replace the update (and the
    // downloaded bytes) that is about to be installed.
    if (get().updateDownloading || get().updateDownloaded) return;
    set({ updateChecking: true });
    try {
      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check();
      // A download may have started while this was in flight.
      if (get().updateDownloading || get().updateDownloaded) return;
      // Each check holds a resource on the Rust side; checks are frequent.
      void cachedUpdate?.close?.().catch(() => {});
      cachedUpdate = update ?? null;
      if (update?.available) {
        set({ pendingUpdate: { version: update.version, body: update.body ?? null } });
      } else {
        set({ pendingUpdate: null });
      }
    } catch {
      // Offline now says nothing about the update already found: keep it.
      throw new Error('Failed to check for updates');
    } finally {
      set({ updateChecking: false });
    }
  },

  downloadUpdate: async () => {
    const update = cachedUpdate;
    if (!update?.available || get().updateDownloading || get().updateDownloaded) return;
    set({ updateDownloading: true, updateProgress: 0 });
    try {
      let downloaded = 0;
      let total = 0;
      await update.download((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0;
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength;
          total = event.data.contentLength ?? total;
          const percent = event.data.percent ?? (total > 0 ? (downloaded / total) * 100 : undefined);
          if (percent !== undefined && Number.isFinite(percent)) {
            set({ updateProgress: Math.max(0, Math.min(100, Math.floor(percent))) });
          }
        } else if (event.event === 'Finished') {
          set({ updateProgress: 100 });
        }
      });
      set({ updateDownloaded: true });
    } catch (e) {
      console.error('Update download failed:', e);
      showToast('Spacron could not download the update. Try again.', 'error', 7000);
    } finally {
      set({ updateDownloading: false });
    }
  },

  installUpdate: async () => {
    if (!get().updateDownloaded) await get().downloadUpdate();
    const update = cachedUpdate;
    if (!update || !get().updateDownloaded) return;
    try {
      const { relaunch } = await import('@tauri-apps/plugin-process');
      writeDeferred(null);
      set({ installOnLaunch: null });
      await update.install();
      await relaunch();
    } catch (e) {
      console.error('Update install failed:', e);
      showToast('Spacron could not install the update. Try again.', 'error', 7000);
    }
  },

  installOnNextLaunch: () => {
    const version = get().pendingUpdate?.version;
    if (!version) return;
    writeDeferred(version);
    set({ installOnLaunch: version });
    showToast(`Spacron ${version} will install the next time you open it.`, 'success', 5000);
  },
}));

/**
 * Releases are looked for quietly this often, and again when the window gets
 * focus. Each look is one small file from GitHub: seconds apart would be
 * thousands of requests a day for something that changes a few times a week.
 */
const CHECK_INTERVAL_MS = 2 * 60 * 1000;
const FOCUS_CHECK_GAP_MS = 30 * 1000;
const FIRST_CHECK_DELAY_MS = 2000;

/**
 * "Install when Spacron reopens", carried out. The downloaded bytes do not
 * outlive the process, so this downloads again, then installs.
 */
async function installDeferredUpdate() {
  if (!readDeferred()) return;
  const store = useUpdaterStore.getState();
  if (!store.pendingUpdate) {
    // Nothing newer: already installed, or the release was withdrawn.
    writeDeferred(null);
    useUpdaterStore.setState({ installOnLaunch: null });
    return;
  }
  // Cleared first, so an install that fails cannot repeat at every launch.
  writeDeferred(null);
  useUpdaterStore.setState({ installOnLaunch: null });
  showToast(`Installing Spacron ${store.pendingUpdate.version}…`, 'info', 8000);
  await useUpdaterStore.getState().installUpdate();
}

/** Check shortly after launch, then quietly on a timer. Returns a stop function. */
export function startAppUpdateChecks(): () => void {
  let last = 0;
  const check = () => {
    last = Date.now();
    return useUpdaterStore.getState().checkForUpdate();
  };
  const quietly = () => void check().catch(() => {});
  const first = setTimeout(() => void check().then(installDeferredUpdate).catch(() => {}), FIRST_CHECK_DELAY_MS);
  const timer = setInterval(quietly, CHECK_INTERVAL_MS);
  const onFocus = () => { if (Date.now() - last >= FOCUS_CHECK_GAP_MS) quietly(); };
  if (typeof window !== 'undefined') window.addEventListener('focus', onFocus);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
    if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus);
  };
}
