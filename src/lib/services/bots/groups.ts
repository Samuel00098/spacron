import { invoke } from '@tauri-apps/api/core';
import { get, writable } from '$lib/stores/storeCompat';
import { botsOpen, selectedBotId, selectedGroupId } from './bots';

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
}

/** Group chats between local bots. */
export const botGroups = writable<BotGroup[]>([]);

export async function refreshGroups(): Promise<void> {
  const res = await invoke<{ groups: BotGroup[] }>('local_bot_groups_state', {});
  botGroups.set(res.groups ?? []);
}

export async function saveGroup(name: string, botIds: string[], id?: string): Promise<string> {
  const res = await invoke<{ id: string }>('local_bot_group_save', { args: { id, name, botIds } });
  await refreshGroups();
  return res.id;
}

export async function deleteGroup(id: string): Promise<void> {
  await invoke('local_bot_group_delete', { args: { id } });
  if (get(selectedGroupId) === id) selectedGroupId.set(null);
  await refreshGroups();
}

export async function clearGroup(id: string): Promise<void> {
  await invoke('local_bot_group_clear', { args: { id } });
  await refreshGroups();
}

export async function sendGroupMessage(id: string, message: string): Promise<void> {
  await invoke('local_bot_group_send', { args: { id, message } });
  await refreshGroups();
}

export function openGroup(id: string | null): void {
  selectedBotId.set(null);
  selectedGroupId.set(id);
  botsOpen.set(true);
}
