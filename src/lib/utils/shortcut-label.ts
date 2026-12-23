/** Return whether a browser reports an Apple desktop/mobile platform. */
export function isMacPlatform(platform?: string, userAgent?: string): boolean {
  const reportedPlatform = platform ?? (typeof navigator !== 'undefined' ? navigator.platform : '');
  const reportedUserAgent = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  return /Mac|iPhone|iPad|iPod/i.test(reportedPlatform) || /Mac OS X/i.test(reportedUserAgent);
}

/**
 * Render the canonical shortcut syntax using the platform's familiar labels.
 * Stored bindings intentionally remain `Ctrl+...` so one shortcut works on
 * Windows/Linux and maps to Command through `matchShortcut` on macOS.
 */
export function formatShortcutLabel(shortcut: string, platform?: string, userAgent?: string): string {
  const mac = isMacPlatform(platform, userAgent);

  return shortcut
    .split('+')
    .map((part) => {
      const token = part.trim();
      const lower = token.toLowerCase();
      if (lower === 'commandorcontrol' || lower === 'cmdorctrl' || lower === 'ctrl' || lower === 'control') {
        return mac ? '⌘' : 'Ctrl';
      }
      if (lower === 'meta' || lower === 'cmd' || lower === 'command') {
        return mac ? '⌘' : 'Meta';
      }
      if (lower === 'shift') return mac ? '⇧' : 'Shift';
      if (lower === 'alt' || lower === 'option') return mac ? '⌥' : 'Alt';
      if (lower === 'escape') return 'Esc';
      return token;
    })
    .join('+');
}
