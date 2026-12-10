/**
 * One-time cleanup on the first launch of a new app version: older versions
 * gave every agent its own terminal panel, which project chats replace. Clears
 * saved local agent panes before the workspace can restore them.
 */
import { getVersion } from '$lib/platform/shims/app';

export const LAST_SEEN_VERSION_KEY = 'spacron_agent_panel_cleanup_version';

export async function closeAgentPanelsAfterUpdate(): Promise<void> {
  try {
    const current = await getVersion();
    if (!current || current === '0.0.0') return;
    const previous = localStorage.getItem(LAST_SEEN_VERSION_KEY);
    // Existing installs predate this key, so a missing value is treated as an update too.
    if (previous === current) return;
    // Inactive projects restore their terminals when opened, possibly long
    // after startup. Clean their snapshots before any workspace restores them.
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('spacron_project_') || key.startsWith('spacron_project_remote:')) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      let project: { terminalPanes?: Array<{ agentPreset?: string; ownerTaskId?: string } | null> } | null;
      try {
        project = JSON.parse(raw);
      } catch {
        continue;
      }
      const savedPanes = project?.terminalPanes;
      if (!Array.isArray(savedPanes)) continue;
      const terminalPanes = savedPanes.map((pane) =>
        pane?.agentPreset && !pane.ownerTaskId ? { hasSession: false } : pane,
      );
      if (terminalPanes.some((pane, index) => pane !== savedPanes[index])) {
        localStorage.setItem(key, JSON.stringify({ ...project, terminalPanes }));
      }
    }
    localStorage.setItem(LAST_SEEN_VERSION_KEY, current);
  } catch (error) {
    console.error('Post-update cleanup failed:', error);
  }
}
