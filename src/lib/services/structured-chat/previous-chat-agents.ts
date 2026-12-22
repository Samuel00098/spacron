import { getAgentDisplayName } from '$lib/stores/terminal';
import { recordItemsSnapshot, type StructuredSessionRecord } from './session-store';

export interface PreviousChatAgent { command: string; name: string; model?: string }

/** Agents this chat was handed over from, newest first, each with the model it last used. */
export function previousChatAgents(record: StructuredSessionRecord, current: string): PreviousChatAgent[] {
  const agents = new Map<string, PreviousChatAgent>();
  for (const { agentSwitch } of [...recordItemsSnapshot(record.id)].reverse()) {
    if (!agentSwitch || agentSwitch.from.command === current || agents.has(agentSwitch.from.command)) continue;
    agents.set(agentSwitch.from.command, { ...agentSwitch.from, model: agentSwitch.fromModel });
  }
  for (const command of record.previousAgentCommands ?? []) {
    if (command !== current && !agents.has(command)) agents.set(command, { command, name: getAgentDisplayName(command) ?? command });
  }
  return [...agents.values()];
}
