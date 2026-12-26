import { get } from '$lib/stores/storeCompat';
import { getStructuredAgentEntries, pickDefaultStructuredAgent } from './agent-catalog';
import type { StructuredChatAgent } from './panes';
import { isChatDeleting, structuredSessions } from './session-store';

export interface ChatSetup {
  provider: StructuredChatAgent;
  model: string | null;
  effort: string | null;
}

/**
 * What a new chat starts with. `projectId` null is the No Project list.
 *
 * The agent is the one last used in that project (or list), else anywhere. Its
 * model and reasoning level are the last ones used with it, looked for in the same
 * order. Null leaves the choice to the agent's own default.
 */
export function newChatSetup(projectId: string | null, state = get(structuredSessions)): ChatSetup {
  // Newest added first, so two chats made in the same millisecond keep that order.
  const chats = Object.values(state).reverse()
    .filter((record) => (record.listChat === true || record.standalone === true)
      && !record.arenaMetrics && !record.side && !record.fromPill && !isChatDeleting(record.id))
    .sort((x, y) => y.updatedAt - x.updatedAt);
  const here = chats.filter((record) => projectId === null ? record.standalone === true : record.projectId === projectId);
  const recent = [...here, ...chats];
  const installed = new Set(getStructuredAgentEntries().filter((entry) => entry.installed).map((entry) => entry.agent));
  const provider = recent.find((record) => installed.has(record.provider))?.provider ?? pickDefaultStructuredAgent();
  const used = recent.find((record) => record.provider === provider && record.model);
  // Taken together: a reasoning level belongs to the model it was used with.
  return { provider, model: used?.model ?? null, effort: used?.effort ?? null };
}
