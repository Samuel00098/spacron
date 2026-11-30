/**
 * Remote Control for structured Claude chats: the chat appears in the Claude
 * app (phone and claude.ai/code) and can be driven from there. Asked for over
 * the same control channel as everything else (checked against Claude Code
 * 2.1.332: `remote_control` answers with a session URL).
 */
import { get } from '$lib/stores/storeCompat';
import { agentRemoteControl } from '$lib/stores/settings';

/** On unless switched off for this agent in Settings. */
export function remoteControlWanted(command: string, settings?: Record<string, boolean> | null): boolean {
  try {
    return (settings ?? get(agentRemoteControl))?.[command] !== false;
  } catch {
    return false;
  }
}

/** Whether a replayed user frame is something typed on another device. */
export function remoteUserText(frame: Record<string, unknown>, sentHere: ReadonlySet<string>): { id: string; text: string } | null {
  if (frame.type !== 'user' || frame.isReplay !== true || frame.isSynthetic === true || frame.parent_tool_use_id) return null;
  const id = typeof frame.uuid === 'string' ? frame.uuid : '';
  if (!id || sentHere.has(id)) return null;
  const content = (frame.message as { content?: unknown } | undefined)?.content;
  const text = (typeof content === 'string' ? content : Array.isArray(content)
    ? content.map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : '')).join('\n')
    : '').trim();
  // Command wrappers and interrupt markers are the CLI talking, not the user.
  return text && !/^(<[a-z-]+>|\[Request interrupted)/i.test(text) ? { id, text } : null;
}
