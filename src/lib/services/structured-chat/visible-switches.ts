import type { TerminalChatItem } from '../terminal-chat';

// A picker change shows at the end of the chat as soon as it is made. Further picks
// before the next prompt update that one row, and picking the original again removes it.
export function visibleSwitches(items: TerminalChatItem[]): TerminalChatItem[] {
  if (!items.some(item => item.agentSwitch)) return items;
  // Same-provider changes live in preloaded history while the preceding
  // answer may still be in the provider's live buffer.
  const anchored = new Map<string, TerminalChatItem[]>();
  for (const item of items) {
    const id = item.agentSwitch?.afterItemId;
    if (id) anchored.set(id, [...(anchored.get(id) ?? []), item]);
  }
  const ordered = anchored.size ? items.flatMap(item =>
    item.agentSwitch?.afterItemId ? [] : [item, ...(anchored.get(item.id) ?? [])]) : items;
  const result: TerminalChatItem[] = [];
  let prompted = false;
  let answered = false;
  let pending: TerminalChatItem | undefined;
  const showPending = () => {
    const change = pending?.agentSwitch;
    if (pending && change && (change.from.command !== change.to.command ||
        (change.fromModel || 'default') !== (change.model || 'default'))) {
      result.push(pending);
    }
    pending = undefined;
  };
  for (const item of ordered) {
    if (item.agentSwitch) {
      if ((answered || pending || (prompted && item.agentSwitch.interrupted)) && item.agentSwitch.carriesContext) {
        const first = pending?.agentSwitch ?? item.agentSwitch;
        const { from, fromModel } = first;
        const { to } = item.agentSwitch;
        pending = {
          ...item,
          text: `Switched from ${from.name} to ${to.name}`,
          agentSwitch: { ...item.agentSwitch, from, fromModel },
        };
      }
      continue;
    }
    if (item.kind === 'user') {
      showPending();
      prompted = true;
      answered = false;
    } else if (prompted && item.kind === 'assistant' && item.text.trim()) {
      answered = true;
    }
    result.push(item);
  }
  showPending();
  return result;
}
