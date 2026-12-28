import fs from 'node:fs';
import path from 'node:path';

const LOCAL_STATE = 'Local State';

/**
 * Chromium storage for the development app. Two running apps cannot share one
 * profile: the second one's IndexedDB hangs and its CacheStorage fails, which
 * leaves pages such as Cloudflare's check on "Verifying…" forever.
 *
 * The first run copies the interface's own storage, and `Local State`, which
 * holds the key for secrets already saved in the shared data folder.
 */
export function prepareDevSessionData(userData: string): string {
  const target = path.join(userData, 'dev-session');
  fs.mkdirSync(target, { recursive: true });
  if (fs.existsSync(path.join(target, LOCAL_STATE))) return target;
  for (const name of ['Local Storage', 'IndexedDB']) {
    try {
      fs.cpSync(path.join(userData, name), path.join(target, name), {
        recursive: true,
        // The installed app holds this file open while it runs.
        filter: (source) => path.basename(source) !== 'LOCK',
      });
    } catch {
      // A partial database is worse than a fresh one.
      fs.rmSync(path.join(target, name), { recursive: true, force: true });
    }
  }
  // Last, because its presence marks the copy as finished.
  const localState = path.join(userData, LOCAL_STATE);
  if (fs.existsSync(localState)) fs.copyFileSync(localState, path.join(target, LOCAL_STATE));
  return target;
}
