// Pairs a phone with the remote spacron-server so it keeps working while this laptop is off.
import { get } from '$lib/stores/storeCompat';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { backendInvokeRemote } from '$lib/services/pty-bridge-remote';

export interface ServerPhoneDevice { id: string; name: string; created?: number }

/** The box's /phone endpoint, or null when no remote is active or it is not wss://. */
export function serverPhoneUrl(ptyUrl: string | undefined): string | null {
  if (!ptyUrl) return null;
  try {
    const u = new URL(ptyUrl);
    if (u.protocol !== 'wss:') return null;
    u.pathname = '/phone';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch { return null; }
}

export function activeServerPhoneUrl(): string | null {
  return serverPhoneUrl(get(remoteTarget)?.url);
}

export async function createServerDevice(name: string): Promise<{ url: string; token: string; id: string } | null> {
  const url = activeServerPhoneUrl();
  if (!url) return null;
  const device = await backendInvokeRemote<{ id: string; token: string }>('phone_device_create', { name });
  return { url, token: device.token, id: device.id };
}

export async function listServerDevices(): Promise<ServerPhoneDevice[]> {
  if (!get(remoteTarget)) return [];
  const res = await backendInvokeRemote<{ devices?: ServerPhoneDevice[] } | ServerPhoneDevice[]>('phone_device_list', {});
  return Array.isArray(res) ? res : res.devices ?? [];
}

export async function revokeServerDevice(id: string): Promise<void> {
  await backendInvokeRemote('phone_device_revoke', { id });
}
