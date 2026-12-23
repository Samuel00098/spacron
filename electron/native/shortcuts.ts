import { globalShortcut } from 'electron';

const STOP_SHORTCUT = 'CommandOrControl+Alt+Escape';
let snapshotShortcut: string | null = null;

export function setComputerUseStopShortcut(enabled: boolean, onTriggered: () => void): void {
  try {
    if (enabled) {
      if (!globalShortcut.isRegistered(STOP_SHORTCUT)) {
        globalShortcut.register(STOP_SHORTCUT, onTriggered);
      }
    } else if (globalShortcut.isRegistered(STOP_SHORTCUT)) {
      globalShortcut.unregister(STOP_SHORTCUT);
    }
  } catch (err) {
    console.error('[shortcuts] failed to toggle stop shortcut:', err);
  }
}

export function setSnapshotShortcut(
  accelerator: string | null,
  onTriggered: () => void,
): { ok: boolean; error?: string } {
  try {
    if (snapshotShortcut && snapshotShortcut !== STOP_SHORTCUT) {
      if (globalShortcut.isRegistered(snapshotShortcut)) {
        globalShortcut.unregister(snapshotShortcut);
      }
      snapshotShortcut = null;
    }
    const clean = accelerator?.trim() || '';
    if (!clean) return { ok: true };
    if (clean === STOP_SHORTCUT) {
      return { ok: false, error: 'That shortcut is reserved for stopping Computer Use.' };
    }
    const registered = globalShortcut.register(clean, onTriggered);
    if (!registered) {
      return { ok: false, error: `Could not register "${clean}". Another app may already be using it.` };
    }
    snapshotShortcut = clean;
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[shortcuts] failed to set snapshot shortcut:', err);
    return { ok: false, error: message };
  }
}

export function unregisterAllShortcuts(): void {
  try {
    snapshotShortcut = null;
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
}
