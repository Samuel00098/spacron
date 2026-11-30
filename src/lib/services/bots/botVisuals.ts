import { stripTerminalOutput } from '../orchestrator/activity-log';

/**
 * Put the pages a bot saved during a run above its answer, as project chats do
 * with `html_render`. One the answer already places is left where it is.
 */
export function withSavedVisuals(reply: string, files: string[] | undefined): string {
  const lines = (files ?? [])
    .filter((file) => /^[A-Za-z0-9][A-Za-z0-9._-]*\.html$/.test(file) && !reply.includes(`file="${file}"`))
    .map((file) => `::spacron-visual{file="${file}"}`);
  return lines.length ? `${lines.join('\n')}\n\n${reply}` : reply;
}

/**
 * Turn a bot run log into the chat reply text, prepending any saved visuals
 * whether the agent produced a structured `reply` (Codex/OpenCode) or plain
 * log `text` (Antigravity, Claude, Gemini, etc.).
 */
export function botChatReply(log: { text: string; reply?: string; visuals?: string[] }): string {
  const body = log.reply !== undefined
    ? log.reply
    : log.text.includes('\x1b')
      ? stripTerminalOutput(log.text.replace(/\r\n/g, '\n'))
      : log.text;
  return withSavedVisuals(body, log.visuals);
}
