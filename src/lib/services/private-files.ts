/**
 * Ignored local files (`.env`, local configs, etc.). A project on a server often
 * cannot run without them, but they can hold secrets, so each send is the user's decision.
 */
import { invoke } from '@tauri-apps/api/core';
import { showToast } from '$lib/stores/notification';
import { askServerQuestion } from '$lib/stores/serverProjects';
import { backendInvoke } from './backend';

/** Offers the ignored files the server's copy lacks. Returns the ones that were sent; a failure never stops the move. */
export async function offerPrivateFiles(local: string, remote: string, server: string): Promise<string[]> {
  try {
    const files = await invoke<{ path: string; text: string }[]>('project_sync_private', { root: local });
    if (!files?.length) return [];
    const missing = await backendInvoke<string[]>('remote_project_missing', { path: remote, paths: files.map((f) => f.path) });
    if (!missing?.length) return [];
    const { choice, selected } = await askServerQuestion({
      title: `Send ${missing.length === 1 ? missing[0] : 'these ignored files'} to ${server}?`,
      body: `Git ignores ${missing.length === 1 ? 'this file' : 'these files'}, so ${missing.length === 1 ? 'it was' : 'they were'} not sent with the project. The project may need ${missing.length === 1 ? 'it' : 'them'} to run. Files like this often hold passwords and keys, and agents on ${server} will be able to read them.`,
      selectableItems: missing.length > 1 ? missing : undefined,
      confirm: 'Send',
      cancel: "Don't send",
    });
    if (choice !== 'confirm') return [];
    const chosen = selected ? missing.filter((p) => selected.includes(p)) : missing;
    if (!chosen.length) return [];
    return await backendInvoke<string[]>('remote_project_private', { path: remote, files: files.filter((f) => chosen.includes(f.path)) });
  } catch (error) {
    showToast(`The ignored files were not sent: ${error instanceof Error ? error.message : String(error)}`, 'warning', 9000);
    return [];
  }
}
