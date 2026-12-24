import { invoke } from '@tauri-apps/api/core';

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

export async function arenaHistoryId(): Promise<string | null> {
  try {
    return await invoke<string | null>('arena_history_id');
  } catch (error) {
    if (!String(error).includes('Unknown RPC command')) console.warn('Could not locate Arena history', error);
    return null;
  }
}
