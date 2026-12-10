/**
 * One-time cleanup on the first launch of a new app version: older versions
 * gave every agent its own terminal panel, which project chats replace. Closes
 * those agent panels only (plain terminals, Bots and the browser stay) so the
 * project opens on its chat instead.
 */
import { getVersion } from '$lib/platform/shims/app';
import { get } from '$lib/stores/storeCompat';
import { sessions, killSession, isAgentSession } from '$lib/stores/terminal';

export const LAST_SEEN_VERSION_KEY = 'spacron_last_seen_version';

export async function closeAgentPanelsAfterUpdate(): Promise<void> {
  try {
    const current = await getVersion();
    if (!current || current === '0.0.0') return;
    const previous = localStorage.getItem(LAST_SEEN_VERSION_KEY);
    localStorage.setItem(LAST_SEEN_VERSION_KEY, current);
    // Existing installs predate this key, so a missing value is treated as an update too.
    if (previous === current) return;
    const agents = get(sessions).filter((session) => isAgentSession(session));
    for (const session of agents) {
      await killSession(session.id).catch(() => {});
    }
  } catch (error) {
    console.error('Post-update cleanup failed:', error);
  }
}
