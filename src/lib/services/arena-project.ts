import { invoke } from '@tauri-apps/api/core';
import { backendInvoke } from './backend';

const errorMessage = (error: unknown) => String((error as { message?: string })?.message ?? error);

type ArenaFolder = { id: string; root_path: string; run_path?: string };

export async function prepareArenaProject(
  run: string,
  count: number,
  sourceId: string | null,
  name?: string,
): Promise<ArenaFolder> {
  try {
    const trimmed = name?.trim();
    return await invoke<ArenaFolder>(
      'arena_prepare_folders',
      trimmed ? { run, count, sourceId, name: trimmed } : { run, count, sourceId },
    );
  } catch (error) {
    // The old command always registered a project, even for an empty run.
    if (String(error).includes('Unknown RPC command: arena_prepare_folders')) {
      throw new Error('Restart the updated Spacron app to start Arena without opening a project.');
    }
    throw error;
  }
}

/** The same folders on the connected server. Their runs are saved under the server itself. */
export async function prepareServerArena(connId: string, count: number, source: string | null, name: string): Promise<ArenaFolder> {
  try {
    const made = await backendInvoke<Omit<ArenaFolder, 'id'>>('arena_prepare_folders', { count, source, name });
    return { ...made, id: `remote:${connId}` };
  } catch (error) {
    if (errorMessage(error).includes('unsupported remote command')) {
      throw new Error('This server has an older Spacron. Update it from the remote setup wizard, or use Git worktrees.');
    }
    throw error;
  }
}

export async function arenaHistoryId(): Promise<string | null> {
  try {
    return await invoke<string | null>('arena_history_id');
  } catch (error) {
    if (!String(error).includes('Unknown RPC command')) console.warn('Could not locate Arena history', error);
    return null;
  }
}
