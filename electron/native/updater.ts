import { app } from 'electron';
import { autoUpdater } from 'electron-updater';

export interface UpdateCheckResult {
  available: boolean;
  version?: string;
  body?: string;
  date?: string;
}

let configured = false;

function ensureConfigured(): void {
  if (configured) return;
  configured = true;
  // Both Windows builds ship from one release, so ARM64 reads its own feed.
  if (process.platform === 'win32' && process.arch === 'arm64') {
    autoUpdater.channel = 'latest-arm64';
    // Setting a channel switches downgrades on; keep them off.
    autoUpdater.allowDowngrade = false;
  }
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  if (!app.isPackaged) {
    return { available: false };
  }
  ensureConfigured();
  const res = await autoUpdater.checkForUpdates();
  if (!res || !res.updateInfo) {
    return { available: false };
  }
  const nextVersion = res.updateInfo.version;
  if (!nextVersion || nextVersion === app.getVersion()) {
    return { available: false };
  }
  return {
    available: true,
    version: nextVersion,
    body: typeof res.updateInfo.releaseNotes === 'string' ? res.updateInfo.releaseNotes : '',
    date: res.updateInfo.releaseDate,
  };
}

export async function downloadAndInstallAppUpdate(
  onProgress: (event: { event: string; data?: Record<string, unknown> }) => void,
): Promise<void> {
  if (!app.isPackaged) {
    throw new Error('Auto-update is only available in packaged builds.');
  }
  ensureConfigured();

  const handleProgress = (p: { total: number; delta: number; transferred: number; percent: number }) => {
    onProgress({
      event: 'Progress',
      data: { chunkLength: p.delta, contentLength: p.total, percent: p.percent },
    });
  };

  autoUpdater.on('download-progress', handleProgress);
  onProgress({ event: 'Started', data: {} });
  try {
    await autoUpdater.downloadUpdate();
    onProgress({ event: 'Finished', data: {} });
  } finally {
    autoUpdater.off('download-progress', handleProgress);
  }
}

export function relaunchApp(): void {
  if (app.isPackaged) {
    autoUpdater.quitAndInstall(false, true);
  } else {
    app.relaunch();
    app.exit(0);
  }
}
