/**
 * Live status of every saved server, not only the connected one.
 *
 * Each check is a short, separate connection made by the backend
 * (`remote_machine_probe`), so it never touches the active workspace. What a
 * server last said about itself is kept, so an offline one can still be named.
 */
import { invoke } from '@tauri-apps/api/core';
import { get, writable } from '$lib/stores/storeCompat';
import { remoteConnections, type RemoteConnection } from '$lib/stores/remoteWorkspace';

export interface MachineInfo {
  /** Permanent id; null when the server has nowhere to keep one. */
  id: string | null;
  name: string | null;
  kind: string;
  os: string;
  version: string;
}

export type MachineState = 'checking' | 'online' | 'unauthorized' | 'offline';

export interface MachineStatus {
  state: MachineState;
  /** The address this was learned from; an edited address starts afresh. */
  url: string;
  machine: MachineInfo | null;
  lastSeen: number | null;
  detail?: string;
}

interface ProbeResult {
  state: Exclude<MachineState, 'checking'>;
  machine?: MachineInfo | null;
  detail?: string;
}

const SEEN_KEY = 'spacron_remote_machines';

type Seen = Record<string, Pick<MachineStatus, 'url' | 'machine' | 'lastSeen'>>;

function loadSeen(): Seen {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Seen) : {};
  } catch {
    return {};
  }
}

function saveSeen(all: Record<string, MachineStatus>) {
  const saved = new Set(get(remoteConnections).map((c) => c.id));
  const seen: Seen = {};
  for (const [id, s] of Object.entries(all)) {
    if (saved.has(id) && s.lastSeen) seen[id] = { url: s.url, machine: s.machine, lastSeen: s.lastSeen };
  }
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    /* only the offline label is lost */
  }
}

/** Status by saved connection id. */
export const machineStatuses = writable<Record<string, MachineStatus>>({});

/** Identity of this computer (hostname, OS, etc.), loaded once from the backend. */
export const localMachine = writable<MachineInfo | null>(null);

let localMachineReq: Promise<MachineInfo | null> | null = null;

/** Fetch this computer's name and details once. */
export function loadLocalMachineInfo(): Promise<MachineInfo | null> {
  const existing = get(localMachine);
  if (existing) return Promise.resolve(existing);
  if (localMachineReq) return localMachineReq;
  localMachineReq = invoke<MachineInfo | null>('local_machine_info')
    .then((info) => {
      if (info && typeof info === 'object') {
        localMachine.set(info);
        return info;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      localMachineReq = null;
    });
  return localMachineReq;
}

/** Computer name exposed synchronously by the desktop preload bridge, if any. */
function bridgeComputerName(): string {
  if (typeof window === 'undefined') return '';
  const raw = window.__spacronBridge?.computerName?.trim() ?? '';
  return raw.replace(/\.local$/i, '');
}

/** Label for the local machine, placing the computer's name in front when known. */
export function localComputerLabel(machine: MachineInfo | null): string {
  const name = machine?.name?.trim().replace(/\.local$/i, '') || bridgeComputerName();
  return name ? `${name} · This computer` : 'This computer';
}

const inFlight = new Map<string, Promise<void>>();

async function check(conn: RemoteConnection): Promise<void> {
  const known = get(machineStatuses)[conn.id] ?? loadSeen()[conn.id];
  const before = known?.url === conn.url ? known : null;
  const put = (status: Partial<MachineStatus> & { state: MachineState }) =>
    machineStatuses.update((all) => ({
      ...all,
      [conn.id]: {
        url: conn.url,
        machine: before?.machine ?? null,
        lastSeen: before?.lastSeen ?? null,
        ...status,
      },
    }));

  // A re-check keeps showing the last answer instead of flickering.
  if (!before || !('state' in before)) put({ state: 'checking' });

  let result: ProbeResult;
  try {
    result = await invoke<ProbeResult>('remote_machine_probe', { id: conn.id, url: conn.url });
  } catch (err) {
    result = { state: 'offline', detail: err instanceof Error ? err.message : String(err) };
  }
  // Removed or re-addressed while we were asking: the answer is about something else.
  if (!get(remoteConnections).some((c) => c.id === conn.id && c.url === conn.url)) return;

  if (result?.state === 'online') {
    put({ state: 'online', machine: result.machine ?? null, lastSeen: Date.now() });
  } else {
    put({ state: result?.state ?? 'offline', detail: result?.detail });
  }
  saveSeen(get(machineStatuses));
}

/** Check every saved server at once; a slow one does not hold up the others. */
export async function refreshMachines(): Promise<void> {
  await Promise.all(
    get(remoteConnections).map((conn) => {
      const key = `${conn.id} ${conn.url}`;
      const running = inFlight.get(key);
      if (running) return running;
      const next = check(conn).finally(() => inFlight.delete(key));
      inFlight.set(key, next);
      return next;
    }),
  );
}

const REFRESH_MS = 30_000;

/** Keep statuses fresh while something shows them. Returns the stop function. */
export function watchMachines(): () => void {
  const refresh = () => {
    if (document.visibilityState !== 'hidden') void refreshMachines();
  };
  let addresses: string | null = null;
  // Also runs once right away, and again when a server is added or edited.
  const unsubscribe = remoteConnections.subscribe((list) => {
    const next = list.map((c) => `${c.id} ${c.url}`).join('\n');
    if (next === addresses) return;
    addresses = next;
    refresh();
  });
  const timer = setInterval(refresh, REFRESH_MS);
  window.addEventListener('focus', refresh);
  return () => {
    unsubscribe();
    clearInterval(timer);
    window.removeEventListener('focus', refresh);
  };
}

const OS_LABEL: Record<string, string> = { linux: 'Linux', macos: 'macOS', windows: 'Windows' };
const KIND_LABEL: Record<string, string> = {
  cloud: 'Cloud server',
  server: 'Server',
  laptop: 'Laptop',
  desktop: 'Desktop',
};

/** One line about a server, e.g. "Online · build-box · Cloud server · Linux". */
export function describeMachine(status: MachineStatus | undefined): string {
  if (!status || status.state === 'checking') return 'Checking…';
  const m = status.machine;
  const about = m ? [m.name, KIND_LABEL[m.kind], OS_LABEL[m.os] ?? m.os].filter(Boolean) : [];
  if (status.state === 'online') {
    return ['Online', ...(m ? about : ['update the server to see its details'])].join(' · ');
  }
  if (status.state === 'unauthorized') return 'Token not accepted. Edit this server to fix it.';
  const seen = status.lastSeen ? `last seen ${new Date(status.lastSeen).toLocaleString()}` : null;
  return ['Offline', ...about, seen].filter(Boolean).join(' · ');
}

/** Name of another saved connection that leads to the same machine, if any. */
export function sameMachineAs(
  id: string,
  statuses: Record<string, MachineStatus>,
  connections: Pick<RemoteConnection, 'id' | 'name' | 'url'>[],
): string | null {
  const known = (c: Pick<RemoteConnection, 'id' | 'url'>) => {
    const s = statuses[c.id];
    return s?.url === c.url ? s.machine?.id ?? null : null;
  };
  const self = connections.find((c) => c.id === id);
  const machine = self && known(self);
  if (!machine) return null;
  return connections.find((c) => c.id !== id && known(c) === machine)?.name ?? null;
}
