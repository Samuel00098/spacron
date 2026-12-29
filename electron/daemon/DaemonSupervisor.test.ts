import { expect, it } from 'vitest';
import { daemonEnvironment } from './DaemonSupervisor';

it.each(['linux', 'darwin'] as const)('extends a minimal %s desktop PATH without overriding the selected CLI', platform => {
  const env = { HOME: '/home/test user', PATH: '/custom/bin:/usr/bin:/bin', CODEX_HOME: '/work/codex' };
  const next = daemonEnvironment(platform, env);
  expect(next.PATH?.startsWith(env.PATH + ':')).toBe(true);
  expect(next.PATH?.split(':')).toContain('/home/test user/.opencode/bin');
  expect(next.PATH?.split(':')).toContain('/home/test user/.local/bin');
  expect(next.PATH?.split(':')).toContain('/home/test user/.local/share/pnpm');
  expect(next.PATH?.split(':')).toContain('/home/test user/.cargo/bin');
  expect(next.PATH?.split(':')).toContain(platform === 'darwin' ? '/opt/homebrew/bin' : '/home/linuxbrew/.linuxbrew/bin');
  expect(next.PATH?.split(':')).toContain(platform === 'darwin' ? '/opt/homebrew/bin' : '/snap/bin');
  expect(next.CODEX_HOME).toBe(env.CODEX_HOME);
  expect(daemonEnvironment(platform, next)).toEqual(next);
});

it('leaves the Windows environment and its Path casing alone', () => {
  const env = { Path: 'C:\\Tools' };
  expect(daemonEnvironment('win32', env)).toBe(env);
});
