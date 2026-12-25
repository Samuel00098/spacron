/**
 * An agent CLI asks before each Spacron tool. For the desktop tools that is a
 * second question: Spacron's own per-window permission is what protects them.
 * Apart from `computer-use-access.ts` because the chat sessions import this.
 */
import { get } from '$lib/stores/storeCompat';
import { computerUse, computerUseFullAccess } from '$lib/stores/settings';

/** `title` names one of Spacron's own `desktop_*` tools and nothing else. */
export function isDesktopTool(title: string): boolean {
  return /^(Claude wants to use )?(mcp__)?spacron-mcp(__|[./: ]{1,2})desktop_[a-z_]+$/.test(title);
}

/** Computer use has Full access, so its tools need no question in a chat either. */
export function autoAllowsDesktopTool(title: string): boolean {
  return isDesktopTool(title) && get(computerUse) === true && get(computerUseFullAccess) === true;
}
