import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const singletonFiles = new Set(['SingletonCookie', 'SingletonLock', 'SingletonSocket', 'lockfile']);

export function factoryResetMarker(userData: string): string {
  return path.join(path.dirname(userData), '.spacron-factory-reset-preserve-accounts');
}

function pendingMarkers(userData: string): string[] {
  return [
    path.join(path.dirname(userData), '.spacron-factory-reset'),
    factoryResetMarker(userData),
  ].filter((marker) => fs.existsSync(marker));
}

export function hasPendingFactoryReset(userData: string): boolean {
  return pendingMarkers(userData).length > 0;
}

function clearDirectory(directory: string, preserve: (name: string) => boolean, chromiumProfile = false): void {
  const info = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error(`Expected an app data directory at ${directory}`);
  }
  for (const name of fs.readdirSync(directory)) {
    if (name.toLowerCase() === 'agent-accounts' || preserve(name)) continue;
    const entry = path.join(directory, name);
    if (chromiumProfile && name.toLowerCase() === 'partitions') {
      clearDirectory(entry, (partition) => partition.startsWith('spacron-web-session-'));
    } else {
      fs.rmSync(entry, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    }
  }
}

// Run before Chromium opens its profile and before the daemon loads any state.
// Leave the marker in place if cleanup fails so the next launch can retry.
export function applyPendingFactoryReset(userData: string, appData: string): void {
  const markers = pendingMarkers(userData);
  if (markers.length === 0) return;
  const configHome = process.platform === 'linux'
    ? (process.env.XDG_CONFIG_HOME && path.isAbsolute(process.env.XDG_CONFIG_HOME)
        ? process.env.XDG_CONFIG_HOME
        : path.join(os.homedir(), '.config'))
    : appData;
  const profile = path.resolve(userData);
  if (path.basename(profile).toLowerCase() !== 'spacron' || !path.isAbsolute(configHome)) {
    throw new Error('Unexpected Spacron data directory.');
  }
  const profileInfo = fs.statSync(profile, { throwIfNoEntry: false });
  // Chromium may store the encryption key for the retained sign-in partitions here.
  clearDirectory(profile, (name) => singletonFiles.has(name) || name === 'Local State', true);
  for (const name of ['spacron', 'soryq']) {
    const directory = path.resolve(configHome, name);
    const info = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!info || (profileInfo && info.dev === profileInfo.dev && info.ino === profileInfo.ino)) continue;
    clearDirectory(directory, () => false);
  }
  for (const marker of markers) fs.unlinkSync(marker);
}
