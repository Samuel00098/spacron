import { writable, get } from '$lib/stores/storeCompat';
import { backendInvoke } from '$lib/services/backend';
import { runEmbeddedCommand } from './embeddedRun';
import { activeProject } from './workspace';

export interface VerificationResult {
  command: string;
  exitCode: number | null;
  output: string;
  startedAt: number;
  finishedAt: number;
}
export const verificationResults = writable<Record<string, VerificationResult>>({});
export const verificationBusy = writable<Record<string, boolean>>({});

export function packageCommands(raw: string): { run: string; checks: string[] } {
  const manifest = JSON.parse(raw);
  const scripts = manifest.scripts ?? {};
  const manager = typeof manifest.packageManager === 'string' ? manifest.packageManager.split('@')[0] : 'npm';
  const runner = ['npm', 'pnpm', 'yarn', 'bun'].includes(manager) ? manager : 'npm';
  const command = (name: string) => `${runner} run ${name}`;
  const run = typeof scripts.dev === 'string' ? command('dev') : typeof scripts.start === 'string' ? command('start') : '';
  return { run, checks: ['check', 'typecheck', 'lint', 'test', 'build'].filter((name) => typeof scripts[name] === 'string').map(command) };
}

export async function detectVerificationCommands(root: string) {
  const raw = await backendInvoke<string>('fs_read_file', { path: `${root}/package.json` });
  return packageCommands(raw);
}

export async function verifyProject(projectId: string, command: string): Promise<void> {
  if (get(verificationBusy)[projectId]) return;
  if (get(activeProject)?.id !== projectId) throw new Error('Select this project before running its checks.');
  verificationBusy.update((state) => ({ ...state, [projectId]: true }));
  const startedAt = Date.now();
  try {
    const result = await runEmbeddedCommand({ key: `verify:${projectId}`, command, label: 'Verify project', background: true, notify: false });
    verificationResults.update((state) => ({ ...state, [projectId]: {
      command, ...result, output: result.output.slice(-24000), startedAt, finishedAt: Date.now(),
    } }));
  } finally {
    verificationBusy.update((state) => ({ ...state, [projectId]: false }));
  }
}
