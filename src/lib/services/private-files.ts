/**
 * Settings files git ignores (`.env`). A project on a server often cannot run
 * without them, but they hold secrets, so each send is the user's decision.
 */
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '$lib/stores/notification';
import { askServerQuestion } from '$lib/stores/serverProjects';
import { backendInvoke } from './backend';

/** Offers the files the server's copy lacks. Returns the ones that were sent; a failure never stops the move. */
export async function offerPrivateFiles(local: string, remote: string, server: string): Promise<string[]> {
  try {
    const files = await invoke<{ path: string; text: string }[]>('project_sync_private', { root: local });
    if (!files?.length) return [];
    const missing = await backendInvoke<string[]>('remote_project_missing', { path: remote, paths: files.map((f) => f.path) });
    if (!missing?.length) return [];
    const { choice } = await askServerQuestion({
      title: `Send ${missing.length === 1 ? missing[0] : 'these settings files'} to ${server}?`,
      body: `Git ignores ${missing.length === 1 ? 'this file' : 'these files'}, so ${missing.length === 1 ? 'it was' : 'they were'} not sent with the project. The project may need ${missing.length === 1 ? 'it' : 'them'} to run. Files like this often hold passwords and keys, and agents on ${server} will be able to read them.`,
      items: missing.length > 1 ? missing : undefined,
      confirm: 'Send',
      cancel: "Don't send",
    });
    if (choice !== 'confirm') return [];
    return await backendInvoke<string[]>('remote_project_private', { path: remote, files: files.filter((f) => missing.includes(f.path)) });
  } catch (error) {
    showToast(`The settings files were not sent: ${error instanceof Error ? error.message : String(error)}`, 'warning', 9000);
    return [];
  }
}
