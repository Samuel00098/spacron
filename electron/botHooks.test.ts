import { expect, it } from 'vitest';
import { openBotHook, watchBotFile } from './botHooks';
import { mkdtempSync, writeFileSync, utimesSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';

it('wakes on a modification and stops watching on disconnect', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spacron-trigger-'));
  const path = join(dir, 'input.txt');
  writeFileSync(path, 'initial');
  const watcher = watchBotFile(path);
  try {
    expect(watcher.take()).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 150));
    utimesSync(path, new Date(), new Date(Date.now() + 5000));
    await vi.waitFor(() => expect(watcher.take()).toBe(true), { timeout: 4000 });
    expect(watcher.take()).toBe(false);
  } finally {
    watcher.close();
    unlinkSync(path);
    rmdirSync(dir);
  }
});

it('allows one authenticated local event and never forwards its payload', async () => {
  await expect(openBotHook('../bad')).rejects.toThrow();
  const hook = await openBotHook('issue.created');
  try {
    const headers = { authorization: 'Bearer ' + hook.token };
    const post = { method: 'POST', headers, body: 'external text' };
    expect((await fetch(hook.url, { method: 'POST' })).status).toBe(404);
    expect((await fetch(hook.url + 'x', post)).status).toBe(404);
    expect((await fetch(hook.url, { headers })).status).toBe(404);
    expect(hook.take()).toBe(false);
    expect((await fetch(hook.url, post)).status).toBe(202);
    expect(hook.take()).toBe(true);
    expect(hook.take()).toBe(false);
    expect((await fetch(hook.url, post)).status).toBe(429);
  } finally { hook.close(); }
});
