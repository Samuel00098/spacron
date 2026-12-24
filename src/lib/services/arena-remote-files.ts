/** Reads a competitor's output from the connected server, in the shape `phone_bot_file` gives for this computer. */
import { invoke } from '@tauri-apps/api/core';
import { get } from '$lib/stores/storeCompat';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import { backendInvoke } from './backend';
import { bundleArenaPage, type ArenaAsset } from './arena-phone-preview';

type RemoteFile =
  | Extract<ArenaAsset, { kind: 'text' | 'image' }>
  | { kind: 'folder'; entries: { name: string; folder: boolean }[] };

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
};
const IMAGE_LIMIT = 3 * 1024 * 1024;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export async function readRemoteArenaFile(root: string, relative: string, textLimit = 512 * 1024): Promise<RemoteFile> {
  const parts = relative ? relative.split('/') : [];
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\\:\0]/.test(part))) throw new Error('Invalid project path');
  const separator = root.includes('\\') ? '\\' : '/';
  const path = [root.replace(/[\\/]+$/, ''), ...parts].join(separator);
  const name = parts[parts.length - 1];
  // The server says what a path is only through its parent's listing.
  const parent = parts.length ? [root.replace(/[\\/]+$/, ''), ...parts.slice(0, -1)].join(separator) : null;
  const isFolder = !parent || (await backendInvoke<{ name: string; is_dir: boolean }[]>('fs_read_dir', { path: parent }))
    .some((entry) => entry.name === name && entry.is_dir);
  if (isFolder) {
    const entries = await backendInvoke<{ name: string; is_dir: boolean }[]>('fs_read_dir', { path });
    return { kind: 'folder', entries: entries.map((entry) => ({ name: entry.name, folder: entry.is_dir })) };
  }
  const bytes = new Uint8Array(await backendInvoke<number[]>('fs_read_binary', { path }));
  const type = IMAGE_TYPES[name.split('.').pop()?.toLowerCase() ?? ''];
  if (bytes.length > (type ? IMAGE_LIMIT : textLimit)) throw new Error('This file is too large to preview.');
  if (type) return { kind: 'image', uri: `data:${type};base64,${toBase64(bytes)}` };
  if (bytes.includes(0)) throw new Error('Binary file. Open it on desktop.');
  return { kind: 'text', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
}

/** One self-contained page, for a server too old to serve its own pages. */
export async function remoteArenaPage(folder: string, path: string): Promise<string> {
  const slashed = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '');
  const inside = Boolean(folder) && slashed(path).startsWith(slashed(folder) + '/');
  // A linked page can sit outside the output folder: its own folder is the root then.
  const root = inside ? folder : path.replace(/[\\/][^\\/]*$/, '');
  const page = slashed(path).slice(slashed(root).length + 1);
  const read = (relative: string) => readRemoteArenaFile(root, relative, IMAGE_LIMIT);
  const file = await read(page);
  if (file.kind !== 'text') throw new Error('Not a page');
  return bundleArenaPage(page, file.text, read);
}

/** Serves a page from the server's own disk and brings it here through a tunnel, so it runs like any website. */
export async function openRemoteArenaPage(path: string): Promise<{ url: string; stop: () => void }> {
  const remote = get(remoteTarget);
  if (!remote) throw new Error('Not connected to a server.');
  const [served, key] = await backendInvoke<[string, string]>('arena_preview_start', { path });
  const url = new URL(served);
  const remotePort = Number(url.port);
  const stop = () => {
    void backendInvoke('arena_preview_stop', { key }).catch(() => {});
    void invoke('remote_tunnel_close', { url: remote.url, remotePort }).catch(() => {});
  };
  try {
    url.port = String(await invoke<number>('remote_tunnel_forward', { url: remote.url, token: remote.token, remotePort }));
  } catch (error) {
    stop();
    throw error;
  }
  return { url: url.href, stop };
}
