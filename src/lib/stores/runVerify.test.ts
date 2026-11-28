import { describe, expect, it, vi } from 'vitest';
vi.mock('$lib/services/backend', () => ({ backendInvoke: vi.fn() }));
vi.mock('./embeddedRun', () => ({ runEmbeddedCommand: vi.fn() }));
vi.mock('./workspace', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { activeProject: writable(null) };
});
import { packageCommands } from './runVerify';

describe('verification command discovery', () => {
  it('uses the declared package manager and available scripts', () => {
    expect(packageCommands(JSON.stringify({ packageManager: 'pnpm@10', scripts: { dev: 'vite', check: 'tsc', build: 'vite build' } })))
      .toEqual({ run: 'pnpm run dev', checks: ['pnpm run check', 'pnpm run build'] });
  });
  it('supports start scripts and missing scripts', () => {
    expect(packageCommands('{"scripts":{"start":"node app.js"}}')).toEqual({ run: 'npm run start', checks: [] });
    expect(packageCommands('{}')).toEqual({ run: '', checks: [] });
  });
  it('uses npm for unrecognized package managers', () => {
    expect(packageCommands('{"packageManager":"unexpected","scripts":{"check":"tsc"}}').checks).toEqual(['npm run check']);
  });
});
