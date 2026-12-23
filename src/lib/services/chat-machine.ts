/** Which computer a chat's agent runs on: this one, or a connected server. */
import { get } from '$lib/stores/storeCompat';
import { activeConnection, type RemoteConnection } from '$lib/stores/remoteWorkspace';

/** `null`: this computer. The name is kept for a server that was removed since. */
export type ChatMachine = { id: string; name: string } | null;

export interface MachineLabel {
  name: string;
  remote: boolean;
}

/** Where an agent started now would run. */
export function currentMachine(): ChatMachine {
  const active = get(activeConnection);
  return active ? { id: active.id, name: active.name } : null;
}

/** This computer's own name, the way a server is shown by its name. */
function localMachineName(): string {
  const name = typeof window === 'undefined' ? '' : window.__spacronBridge?.computerName?.trim();
  // Macs add ".local" to the name their owner gave them.
  return name?.replace(/\.local$/i, '') || 'This computer';
}

const onWindows = () => typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent);

/** The label for a chat, or null when an older chat gives no sign of where it ran. */
export function machineLabel(
  record: { machine?: ChatMachine; cwd: string },
  connections: Pick<RemoteConnection, 'id' | 'name'>[],
  windows = onWindows(),
): MachineLabel | null {
  if (record.machine) {
    const { id, name } = record.machine;
    return { name: connections.find((c) => c.id === id)?.name ?? name, remote: true };
  }
  const local = { name: localMachineName(), remote: false };
  // Chats from before this was recorded: with no server ever saved there is one answer,
  // and on Windows the shape of the folder path tells the two apart.
  if (record.machine === null || !connections.length || /^[a-z]:[\\/]/i.test(record.cwd)) return local;
  if (windows && record.cwd.startsWith('/')) {
    return { name: connections.length === 1 ? connections[0].name : 'Server', remote: true };
  }
  return null;
}
