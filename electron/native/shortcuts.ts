import { globalShortcut } from 'electron';

const STOP_SHORTCUT = 'CommandOrControl+Alt+Escape';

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

export function unregisterAllShortcuts(): void {
  try {
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
}
