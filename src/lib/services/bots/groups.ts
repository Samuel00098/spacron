import { get, writable } from '$lib/stores/storeCompat';
import {
  LOCAL_HOST, botFromProposal, bots, botsOpen, call, reachableHosts, saveBot, selectedBotId, selectedGroupId, syncHost,
  type BotProposal,
} from './bots';

/** One line in a group chat. `from` is "user", "system" or a bot id. */
export interface GroupMessage { from: string; name: string; text: string; ts: number }
export interface BotGroup {
  id: string;
  name: string;
  botIds: string[];
  messages: GroupMessage[];
  createdAt: number;
  /** Id of the bot answering right now. */
  working?: string | null;
  /** Where the group lives: this PC or a box. Filled in by the app. */
  host: string;
}

/** Group chats between bots, from this PC and the connected box. */
export const botGroups = writable<BotGroup[]>([]);

export async function refreshGroups(): Promise<void> {
  const hosts = reachableHosts();
  const results = await Promise.all(hosts.map(async (host) => {
    try {
      const res = await call<{ groups?: Omit<BotGroup, 'host'>[] }>(host, 'groups');
      return (res.groups ?? []).map((g) => ({ ...g, host }));
    } catch {
      return [] as BotGroup[];
    }
  }));
  botGroups.set(results.flat());
}

function hostOf(id: string): string {
  return get(botGroups).find((g) => g.id === id)?.host ?? LOCAL_HOST;
}

export async function saveGroup(host: string, name: string, botIds: string[], id?: string): Promise<string> {
  const res = await call<{ id: string }>(host, 'group_save', { id, name, botIds });
  await refreshGroups();
  return res.id;
}

export async function deleteGroup(id: string): Promise<void> {
  await call(hostOf(id), 'group_delete', { id });
  if (get(selectedGroupId) === id) selectedGroupId.set(null);
  await refreshGroups();
}

export async function clearGroup(id: string): Promise<void> {
  await call(hostOf(id), 'group_clear', { id });
  await refreshGroups();
}

export async function sendGroupMessage(id: string, message: string): Promise<void> {
  await call(hostOf(id), 'group_send', { id, message });
  await refreshGroups();
}

export function openGroup(id: string | null): void {
  selectedBotId.set(null);
  selectedGroupId.set(id);
  botsOpen.set(true);
}

/**
 * A bot asked for a group chat, perhaps with bots that do not exist yet. Create
 * the new bots (disabled, like any bot a bot makes), push them to the host so it
 * knows them, then make the group.
 */
export async function adoptGroupProposal(host: string, p: BotProposal): Promise<string> {
  const g = p.group;
  if (!g) throw new Error('there was no group in the request');
  const who = p.createdByName || 'A bot';
  const ids: string[] = [];
  const problems: string[] = [];
  for (const spec of g.newBots ?? []) {
    const input = botFromProposal(host, { ...p, group: undefined, spec });
    if (typeof input === 'string') { problems.push(input); continue; }
    ids.push(saveBot(input).id);
  }
  if (ids.length) await syncHost(host);
  const mine = get(bots).filter((b) => b.boxId === host);
  for (const m of g.members ?? []) {
    const key = m.trim().toLowerCase();
    const hit = mine.find((b) => b.id === m) ?? mine.find((b) => b.name.trim().toLowerCase() === key);
    if (hit) ids.push(hit.id);
    else problems.push(`no bot called "${m}"`);
  }
  const botIds = [...new Set(ids)];
  if (botIds.length < 2) throw new Error(`it needs at least two bots${problems.length ? ` (${problems.join('; ')})` : ''}`);
  await call(host, 'group_save', { name: g.name, botIds });
  await refreshGroups();
  return `${who} created the group "${g.name}" with ${botIds.length} bots${problems.length ? `. Skipped: ${problems.join('; ')}` : ''}.`;
}
