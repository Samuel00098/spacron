/**
 * What an agent did in a chat, for the agent that takes over: the files it
 * changed and its recent tool calls. Shared by the handover pop-up
 * (`handoff-coordinator.ts`) and the automatic brief sent after an agent
 * switch or a move (`buildSwitchHandoffContext`).
 */
import type { ChatHandoffExtras } from '$lib/services/chat-context-handoff';
import { conversationLines, wrapContextBlock } from '$lib/services/side-chat-context';
import type { TerminalChatItem } from '$lib/services/terminal-chat';

const EDIT_TOOL = /edit|write|patch|create|replace|multi/i;
const COMMAND_TOOL = /bash|shell|command|exec|terminal|powershell/i;

function pathOf(item: TerminalChatItem): string | null {
  const data = item.toolData as Record<string, unknown> | null | undefined;
  for (const key of ['file_path', 'filePath', 'path', 'file']) {
    const value = data && typeof data === 'object' ? data[key] : null;
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

export function summariseItems(items: readonly TerminalChatItem[]): Pick<ChatHandoffExtras, 'toolSummary' | 'filesTouched'> {
  const tools = items.filter((item) => item.kind === 'tool');
  const files = new Set<string>();
  for (const tool of tools) {
    if (!tool.toolName || !EDIT_TOOL.test(tool.toolName)) continue;
    const path = pathOf(tool);
    if (path) files.add(path);
  }
  const toolSummary = tools.slice(-10).map((tool) => {
    const first = tool.text.split('\n')[0]?.trim() ?? '';
    return `${tool.toolName ?? 'tool'}${first ? `: ${first}` : ''}${tool.toolStatus === 'error' ? ' (failed)' : ''}`;
  });
  return { toolSummary, filesTouched: [...files].slice(-15) };
}

/** Commands the agent ran, newest last, one line each. */
function commandsRun(items: readonly TerminalChatItem[]): string[] {
  return items
    .filter((item) => item.kind === 'tool' && item.toolName && COMMAND_TOOL.test(item.toolName))
    .slice(-10)
    .map((item) => {
      const data = item.toolData as Record<string, unknown> | null | undefined;
      const command = typeof data?.command === 'string' ? data.command : item.text.split('\n')[0] ?? '';
      return `${command.trim().slice(0, 200)}${item.toolStatus === 'error' ? ' (failed)' : ''}`;
    })
    .filter((line) => line.length > 0);
}

/** Who handed a chat over, saved on the record until the brief has been sent. */
export interface HandoverFrom {
  /** The previous agent's display name. */
  agent: string;
  /** The folder it worked in. */
  cwd: string;
  /** Its last turn stopped part-way (interrupted or failed). */
  interrupted: boolean;
  at: number;
}

/**
 * The brief the next agent reads once, with the first message after an agent
 * switch or a move to another project. Null when there is nothing to hand over.
 */
export function buildSwitchHandoffContext(input: {
  from: HandoverFrom;
  /** The agent taking over, by display name. */
  to: string;
  /** The folder the chat works in now. */
  cwd: string;
  goal?: { text: string; state: 'active' | 'paused' } | null;
  items: readonly TerminalChatItem[];
}): string | null {
  const lines = conversationLines(input.items);
  if (!lines.length) return null;
  const sameAgent = input.from.agent === input.to;
  const parts: string[] = [
    sameAgent
      ? 'This chat moved to a new folder, so you start a fresh session. Everything below is for reference; the user\'s message follows it.'
      : `You are taking over this chat from ${input.from.agent}. You have not seen it before. Everything below is for reference; the user's message follows it.`,
  ];
  const moved = input.from.cwd && input.from.cwd !== input.cwd;
  parts.push(moved
    ? `Working folder: ${input.cwd} (it was ${input.from.cwd}; paths below are from there).`
    : `Working folder: ${input.cwd}`);
  if (input.goal?.text) parts.push(`The chat's goal${input.goal.state === 'paused' ? ' (paused)' : ''}: ${input.goal.text}`);
  if (input.from.interrupted) {
    parts.push(`${sameAgent ? 'The' : `${input.from.agent}'s`} last turn stopped part-way. Check what was finished before carrying on.`);
  }
  const { filesTouched, toolSummary } = summariseItems(input.items);
  if (filesTouched?.length) parts.push(`Files ${sameAgent ? 'changed so far' : `${input.from.agent} changed`}:\n${filesTouched.map((file) => `- ${file}`).join('\n')}`);
  const commands = commandsRun(input.items);
  if (commands.length) parts.push(`Commands run:\n${commands.map((command) => `- ${command}`).join('\n')}`);
  else if (toolSummary?.length) parts.push(`Recent tool activity:\n${toolSummary.map((line) => `- ${line}`).join('\n')}`);
  parts.push(`Conversation so far:\n\n${lines.join('\n\n')}`);
  return wrapContextBlock(parts.join('\n\n'));
}
