import { invoke } from '@tauri-apps/api/core';
import { homeDir } from '@tauri-apps/api/path';
import type { Project } from '$lib/types/workspace';

export async function prepareArenaProject(run: string, count: number, sourceId: string | null): Promise<Project> {
  try {
    return await invoke<Project>('workspace_prepare_arena', { run, count, sourceId });
  } catch (error) {
    // A hot-reloaded renderer can be newer than the running desktop daemon.
    // Never retry an operation that reached the real handler and failed.
    if (!String(error).includes('Unknown RPC command: workspace_prepare_arena')) throw error;
    if (sourceId !== null) {
      throw new Error('Copying a project requires the updated Spacron backend. Restart the updated app or choose Empty folders.');
    }
  }

  if (!/^arena-[a-z0-9-]+$/.test(run) || !Number.isInteger(count) || count < 2 || count > 100) {
    throw new Error('Invalid Arena run');
  }
  const parent = await homeDir();
  if (!parent) throw new Error('Home directory unavailable');
  const sep = parent.includes('\\') ? '\\' : '/';
  const name = 'Spacron Arena';
  const path = parent.replace(/[\\/]$/, '') + sep + name;
  const marker = path + sep + '.arena-workspace';
  let created = false;
  let project: Project;
  try {
    project = await invoke<Project>('workspace_create_project', { parent, name });
    created = true;
  } catch (error) {
    if (!String(error).includes('already exists here')) throw error;
    project = await invoke<Project>('workspace_open_project', { path });
  }
  if (project.root_path !== path) throw new Error('Unexpected Arena workspace location.');
  const entries = await invoke<{ name: string; is_dir: boolean }[]>('fs_read_dir', { path });
  const signature = 'Spacron Arena v1';
  if (created) {
    await invoke('fs_write_file', { path: marker, content: signature });
  } else if (entries.some(entry => entry.name === '.arena-workspace' && !entry.is_dir)) {
    if (await invoke<string>('fs_read_file', { path: marker }) !== signature) {
      throw new Error('The existing folder is not an Arena workspace.');
    }
  } else {
    // Early builds could create a complete run without writing the marker.
    // Only recover an Arena-shaped folder, never an unrelated namesake.
    if (!entries.length || !entries.every(entry => entry.is_dir && /^arena-[a-z0-9]+-[a-z0-9]{5}$/.test(entry.name))) {
      throw new Error('The existing folder is not a recognized Arena workspace.');
    }
    const children = await invoke<typeof entries>('fs_read_dir', { path: path + sep + entries[0].name });
    if (!['1', '2'].every(name => children.some(child => child.is_dir && child.name === name))) {
      throw new Error('The existing folder is missing its Arena competitor folders.');
    }
    await invoke('fs_write_file_checked', { path: marker, content: signature, expectedContent: null });
  }
  if (entries.some(entry => entry.name.toLowerCase() === run)) throw new Error('Arena run already exists.');
  for (let i = 1; i <= count; i++) {
    await invoke('fs_create_dir', { path: [path, run, i].join(sep) });
  }
  return project;
}
