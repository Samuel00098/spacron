// Pairs a phone with the remote spacron-server so it keeps working while this laptop is off.
import { get } from '$lib/stores/storeCompat';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { backendInvokeRemote } from '$lib/services/pty-bridge-remote';

export interface ServerPhoneDevice { id: string; name: string; created?: number; control?: boolean }

/** Plain ws:// is fine only on a private network (LAN, Tailscale, loopback); public hosts must use wss://. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.ts.net')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/** The box's /phone endpoint, or null when no remote is active or it is plain ws:// on a public host. */
export function serverPhoneUrl(ptyUrl: string | undefined): string | null {
  if (!ptyUrl) return null;
  try {
    const u = new URL(ptyUrl);
    if (u.protocol !== 'wss:' && !(u.protocol === 'ws:' && isPrivateHost(u.hostname))) return null;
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

/** Let this phone run agents on the server while no desktop is connected. */
export async function setServerDeviceControl(id: string, control: boolean): Promise<void> {
  await backendInvokeRemote('phone_device_set_control', { id, control });
}

export async function revokeServerDevice(id: string): Promise<void> {
  await backendInvokeRemote('phone_device_revoke', { id });
}
