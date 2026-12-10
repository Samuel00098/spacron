import { afterEach, expect, it, vi } from 'vitest';
import { closeAgentPanelsAfterUpdate, LAST_SEEN_VERSION_KEY } from './postUpdateCleanup';

vi.mock('$lib/platform/shims/app', () => ({ getVersion: async () => '5.3.2' }));

afterEach(() => vi.unstubAllGlobals());

it('cleans saved agent panels in every local project once per version', async () => {
  const storage: Record<string, unknown> = {};
  Object.defineProperties(storage, {
    getItem: { value: (key: string) => storage[key] ?? null },
    setItem: { value: (key: string, value: string) => { storage[key] = value; } },
  });
  vi.stubGlobal('localStorage', storage);
  const agent = { agentPreset: 'opencode', hasSession: true };
  const task = { ...agent, ownerTaskId: 'task-1' };
  const shell = { hasSession: true, title: 'PowerShell' };
  const snapshot = { terminalPanes: [agent, task, shell], openFiles: ['README.md'] };
  const saved = JSON.stringify(snapshot);
  localStorage.setItem('spacron_project_active', saved);
  localStorage.setItem('spacron_project_inactive', saved);
  localStorage.setItem('spacron_project_remote:example', saved);

  await closeAgentPanelsAfterUpdate();

  for (const key of ['spacron_project_active', 'spacron_project_inactive']) {
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
      ...snapshot,
      terminalPanes: [{ hasSession: false }, task, shell],
    });
  }
  expect(localStorage.getItem('spacron_project_remote:example')).toBe(saved);
  expect(localStorage.getItem(LAST_SEEN_VERSION_KEY)).toBe('5.3.2');

  localStorage.setItem('spacron_project_active', saved);
  await closeAgentPanelsAfterUpdate();
  expect(localStorage.getItem('spacron_project_active')).toBe(saved);
});
