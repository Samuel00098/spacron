import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ answer: vi.fn(), revoke: vi.fn(async () => {}), pill: false }));
vi.mock('$lib/stores/settings', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { computerUse: writable(true), computerUseFullAccess: writable(false) };
});
vi.mock('$lib/stores/computerUse', async () => ({
  desktopGrantQueue: (await import('$lib/stores/storeCompat')).writable([]), answerDesktopGrant: m.answer, revokeDesktopGrant: m.revoke,
}));
vi.mock('./agent-pill', () => ({ pillHandlesGrant: () => m.pill }));

const { computerUse, computerUseFullAccess } = await import('$lib/stores/settings');
const { desktopGrantQueue } = await import('$lib/stores/computerUse');
const { fullAccessAllows, initComputerUseAccess } = await import('./computer-use-access');
const { autoAllowsDesktopTool } = await import('./desktop-tool-approval');
initComputerUseAccess();

const ask = (over: object) => ({
  requestId: 'r', sessionId: 7, chatId: null, agentName: 'x', kind: 'control', windowTitle: 'Notes', process: 'notepad.exe', reason: '', ...over,
}) as never;
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  desktopGrantQueue.set([]);
  computerUseFullAccess.set(false);
  computerUse.set(true);
  m.pill = false;
  vi.clearAllMocks();
});

it('lets agents work without a question only while Full access is on, and withdraws it after', async () => {
  desktopGrantQueue.set([ask({ requestId: 'a' })]);
  await settle();
  expect(m.answer).not.toHaveBeenCalled();
  // One already waiting is answered when it is switched on.
  computerUseFullAccess.set(true);
  await settle();
  expect(m.answer).toHaveBeenCalledWith('a', true);
  desktopGrantQueue.set([ask({ requestId: 'b', sessionId: null, chatId: 'chat' })]);
  await settle();
  computerUseFullAccess.set(false);
  expect(m.revoke.mock.calls).toEqual([['s:7'], ['c:chat']]);
});

it('still asks about payments and passwords, and leaves the computer agent to its own setting', () => {
  computerUseFullAccess.set(true);
  expect(fullAccessAllows(ask({ kind: 'confirm', sensitive: false }))).toBe(true);
  expect(fullAccessAllows(ask({ kind: 'confirm', sensitive: true }))).toBe(false);
  expect(fullAccessAllows(ask({ kind: 'confirm' }))).toBe(false);
  m.pill = true;
  expect(fullAccessAllows(ask({}))).toBe(false);
  m.pill = false;
  computerUse.set(false);
  expect(fullAccessAllows(ask({}))).toBe(false);
});

it('skips the question of the agent itself for desktop tools and nothing else', () => {
  expect(autoAllowsDesktopTool('mcp__spacron-mcp__desktop_click')).toBe(false);
  computerUseFullAccess.set(true);
  expect(autoAllowsDesktopTool('mcp__spacron-mcp__desktop_click')).toBe(true);
  expect(autoAllowsDesktopTool('Bash')).toBe(false);
  expect(autoAllowsDesktopTool('mcp__spacron-mcp__send_to_agent')).toBe(false);
});
