import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ invoke: vi.fn(), local: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.local }));
vi.mock('$lib/services/backend', () => ({ backendInvoke: h.invoke }));

import { findPastedKeys, forgetSecuredKey, isPastedKeyFile, securedKeysIn, secureOutgoing, securePastedKeys } from './pasted-keys';

// Built at runtime so secret scanners do not flag this file.
const run = 'aB3dE6gH9jK2mN5pQ8sT1vW4xY7zA0cD3fG6';
const openai = ['sk', 'proj', run].join('-');
const claude = ['sk', 'ant', 'api03', run].join('-');
const github = ['ghp', run].join('_');
const google = `AI${'za'}${run.slice(0, 35)}`;

beforeEach(() => {
  let n = 0;
  h.invoke.mockReset();
  h.local.mockReset();
  h.local.mockResolvedValue('C:/local/a.txt');
  h.invoke.mockImplementation(async (command: string, args: { name: string }) => (
    command === 'pasted_secret_save' ? `C:/keys/${args.name}-${++n}.txt` : undefined));
});

it('recognises known keys anywhere and names them', () => {
  const names = (text: string) => findPastedKeys(text).map((key) => key.name);
  expect(names(openai)).toEqual(['OPENAI_API_KEY']);
  expect(names(`use ${claude}, and "${github}"`)).toEqual(['ANTHROPIC_API_KEY', 'GITHUB_TOKEN']);
  expect(names(`https://x.test/?key=${google}`)).toEqual(['GOOGLE_API_KEY']);
});

it('recognises .env secrets by name and leaves ordinary text alone', () => {
  const keys = findPastedKeys(`PORT=3000\nMY_KEY=${openai}\nexport SESSION_SECRET="${run}"\r\nNEXT_PUBLIC_API_KEY=${google}`);
  expect(keys.map(({ name, value }) => [name, value])).toEqual([['MY_KEY', openai], ['SESSION_SECRET', run]]);
  for (const text of [
    'const token = getSessionTokenFromStore1();',
    'API_KEY=your-api-key-goes-here',
    'open sk-learn-tutorials-part-2-overview',
    'MAX_TOKENS=100000000000000000000',
    'commit 95664f82a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5',
  ]) expect(findPastedKeys(text)).toEqual([]);
});

it('swaps keys for references, once per key, and can forget them', async () => {
  const out = await securePastedKeys(`first ${openai}\nagain ${openai}\nthen ${github}`);
  expect(out).not.toContain(openai);
  expect(out).not.toContain(github);
  expect(h.invoke.mock.calls.filter(([command]) => command === 'pasted_secret_save')).toHaveLength(2);
  const keys = securedKeysIn(out);
  expect(keys.map((key) => key.name)).toEqual(['OPENAI_API_KEY', 'GITHUB_TOKEN']);
  await forgetSecuredKey(keys[0]);
  expect(h.invoke).toHaveBeenCalledWith('pasted_secret_delete', { path: keys[0].path });
  expect(securedKeysIn(out)).toHaveLength(1);
});

it('saves nothing when one key fails', async () => {
  h.invoke.mockImplementation(async (command: string, args: { name: string }) => {
    if (command === 'pasted_secret_save' && args.name === 'GITHUB_TOKEN') throw new Error('disk full');
    return 'C:/keys/one.txt';
  });
  await expect(securePastedKeys(`${openai} ${github}`)).rejects.toThrow('disk full');
  expect(h.invoke).toHaveBeenCalledWith('pasted_secret_delete', { path: 'C:/keys/one.txt' });
});

it('keeps a key on the machine that needs it, and forgets it there', async () => {
  const out = await securePastedKeys(openai, undefined, 'local');
  expect(out).toContain('C:/local/a.txt');
  await forgetSecuredKey(securedKeysIn(out)[0]);
  expect(h.local.mock.calls.map(([command]) => command)).toEqual(['pasted_secret_save', 'pasted_secret_delete']);
  expect(h.invoke).not.toHaveBeenCalled();
});

it('swaps a typed key on send, but not in a slash command', async () => {
  expect(await secureOutgoing(`use ${openai}`)).toMatch(/^use \[OPENAI_API_KEY /);
  expect(await secureOutgoing(`/login ${openai}`)).toBe(`/login ${openai}`);
  expect(await secureOutgoing('hello')).toBe('hello');
});

it('stops a send it cannot protect once, then lets it through as text', async () => {
  const key = `${openai}Zz1`;
  h.invoke.mockRejectedValueOnce(new Error('disk full'));
  await expect(secureOutgoing(key)).rejects.toThrow('disk full. Send it again');
  expect(await secureOutgoing(key)).toBe(key);
  const other = `${openai}Zz2`;
  await expect(secureOutgoing(other, { readable: false })).rejects.toThrow('Not sent');
  expect(h.invoke).toHaveBeenCalledTimes(1);
  expect(await secureOutgoing(other, { readable: false })).toBe(other);
});

it('tells saved key files from project files', () => {
  expect(isPastedKeyFile('C:\\Users\\me\\AppData\\Local\\spacron\\pasted-keys\\a.txt')).toBe(true);
  expect(isPastedKeyFile('/home/me/.local/share/spacron/pasted-keys/a.txt')).toBe(true);
  expect(isPastedKeyFile('/home/me/spacron/pasted-keys/../a.txt')).toBe(false);
  expect(isPastedKeyFile('/repo/src/a.txt')).toBe(false);
});
