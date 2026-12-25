import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ invoke: vi.fn(), panes: {} as Record<number, { items: unknown[] }>, transcript: vi.fn() }));
vi.mock('./backend', () => ({ backendInvoke: h.invoke }));
vi.mock('$lib/stores/terminal', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { getSessionAgentStartedAt: () => null, getSessionRoot: () => 'C:/app', sessions: writable([{ id: 9, agentPreset: 'claude' }]) };
});
vi.mock('$lib/stores/remoteWorkspace', async () => ({ remoteTarget: (await import('$lib/stores/storeCompat')).writable(null) }));
vi.mock('./structured-chat/session-store', () => ({ recordForPane: (id: number) => (h.panes[id] ? { id: `chat-${id}`, provider: 'codex', cwd: 'C:/app' } : null) }));
vi.mock('./structured-chat/registry', () => ({ structuredChatProvider: () => ({ get: (id: number) => h.panes[id] }) }));
vi.mock('./terminal-chat', () => ({ getBoundTranscript: () => null, readTerminalTranscript: h.transcript, transcriptAgentFor: () => 'claude' }));

import { agentTurnStates, type AgentTurnPhase } from '$lib/stores/agentTurnState';
import { remoteTarget } from '$lib/stores/remoteWorkspace';
import type { TerminalChatItem } from './terminal-chat';
import { initTurnFiles, pastTurnFiles, turnCardFiles, turnFilesFor, turnStartIndex, type TurnFilesRecord } from './turn-files';

const now = () => new Date().toISOString();
const phase = (id: number, value: AgentTurnPhase) => agentTurnStates.update((all) => ({ ...all, [id]: { phase: value, since: Date.now(), task: 'Build it' } }));
const user = (id: string, time = now(), text = 'Build it'): TerminalChatItem => ({ id, kind: 'user', text, time });
const run = (command: string): TerminalChatItem => ({ id: command, kind: 'tool', text: '', toolName: 'shell', toolInput: command, toolStatus: 'done', time: now() });
const calls = (name: string) => h.invoke.mock.calls.filter(([command]) => command === name);

beforeEach(() => {
  h.invoke.mockReset();
  h.invoke.mockImplementation(async (name: string) => (name === 'turn_files_begin' ? { id: `snap-${calls(name).length}`, root: 'C:/app' }
    : name === 'turn_files_end' ? { root: 'C:/app', truncated: false, files: [{ path: 'out.txt', status: 'added', added: 1, removed: 0, modifiedMs: Date.now(), appWriteMs: null, lines: [] }] }
      : undefined));
});

it('compares each turn once, across a pause for approval', async () => {
  initTurnFiles();
  h.panes[1] = { items: [user('old', '2020-01-01T00:00:00Z'), user('u1'), run('echo x > out.txt')] };
  phase(1, 'working');
  phase(1, 'blocked');
  phase(1, 'working');
  expect(calls('turn_files_begin')).toHaveLength(1);
  phase(1, 'finished');
  await vi.waitFor(() => expect(calls('turn_files_end')).toEqual([['turn_files_end', { id: 'snap-1', keep: false }]]));
  phase(1, 'idle');
  expect(calls('turn_files_end')).toHaveLength(1);
});

it('compares a turn that went quiet again when it really ends, and drops it for a new prompt', async () => {
  h.panes[2] = { items: [user('u1')] };
  phase(2, 'working');
  phase(2, 'quiet');
  await vi.waitFor(() => expect(calls('turn_files_end')[0]?.[1]).toEqual({ id: 'snap-1', keep: true }));
  phase(2, 'finished');
  await vi.waitFor(() => expect(calls('turn_files_end')[1]?.[1]).toEqual({ id: 'snap-1', keep: false }));
  phase(2, 'working');
  phase(2, 'quiet');
  phase(2, 'working');
  await vi.waitFor(() => expect(calls('turn_files_discard')).toEqual([['turn_files_discard', { id: 'snap-2' }]]));
  expect(calls('turn_files_begin')).toHaveLength(3);
});

it('compares turns on a server, but never asks another machine about them', async () => {
  const target = remoteTarget as unknown as { set: (value: { url: string } | null) => void };
  target.set({ url: 'wss://box' });
  h.panes[3] = { items: [user('u1')] };
  phase(3, 'working');
  expect(calls('turn_files_begin')).toHaveLength(1);
  target.set(null);
  phase(3, 'finished');
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(calls('turn_files_end')).toHaveLength(0);
  // A server from before this existed is asked once.
  target.set({ url: 'wss://old' });
  h.invoke.mockRejectedValue(new Error('unsupported remote command: turn_files_begin'));
  for (const value of ['working', 'finished'] as const) { phase(3, value); await new Promise((resolve) => setTimeout(resolve, 5)); }
  phase(3, 'working');
  expect(calls('turn_files_begin')).toHaveLength(2);
  phase(3, 'finished');
  target.set(null);
});

it('works out earlier turns from their commands and the files as they are now', async () => {
  const prompt = user('p', '2026-01-01T10:00:00Z');
  const command = { ...run('echo x > src/A.ts; rm b.ts; echo y > gone.ts'), time: '2026-01-01T10:00:05Z' };
  h.invoke.mockResolvedValue({ root: 'C:/app', files: [
    { index: 0, path: 'src/A.ts', modifiedMs: Date.parse('2026-01-02T10:00:00Z') }, { index: 1, path: 'b.ts', modifiedMs: null }, { index: 2, path: 'gone.ts', modifiedMs: null },
  ] });
  const [record] = await pastTurnFiles([{ prompt, items: [command] }], 'C:/app');
  expect(calls('turn_files_times')[0][1]).toEqual({ cwd: 'C:/app', paths: ['C:/app/src/A.ts', 'C:/app/b.ts', 'C:/app/gone.ts'] });
  const card = turnCardFiles('C:/app', [], turnFilesFor([record], prompt));
  expect(card.files.map((file) => [file.path, file.deleted, file.byCommand])).toEqual([['src/A.ts', false, true], ['b.ts', true, true]]);
  expect(card.past).toBe(true);
});

it("does not take another agent's transcript for this one's", () => {
  const start = Date.now();
  const items = [user('a', '2020-01-01T00:00:00Z'), user('b', new Date(start).toISOString())];
  expect(turnStartIndex(items, start, 'Build it')).toBe(1);
  expect(turnStartIndex(items, start, 'Something else')).toBe(-1);
  expect(turnStartIndex(items, start + 60_000, '')).toBe(-1);
  expect(turnStartIndex(items, start + 60_000, null)).toBe(1);
});

it('adds the compared files to the right turn, without repeating reported ones', () => {
  const change = (path: string) => ({ path, status: 'modified' as const, added: 2, removed: 1, modifiedMs: 1, appWriteMs: null, lines: [{ type: 'add' as const, text: 'x' }] });
  const record: TurnFilesRecord = {
    id: 't', keys: ['k'], promptId: 'live-id', promptAt: Date.parse('2026-01-01T10:00:00Z'), endedAt: 0, root: 'C:/app', truncated: false,
    files: [{ file: change('src/a.ts'), owner: 'command' }, { file: change('b.ts'), owner: 'command' }, { file: change('c.ts'), owner: 'unclear' }],
  };
  expect(turnFilesFor([record], user('other-id', '2026-01-01T10:00:01Z'))).toBe(record);
  expect(turnFilesFor([record], user('other-id', '2026-01-01T11:00:00Z'))).toBeNull();
  // Transcript ids such as "user-1" repeat between conversations.
  expect(turnFilesFor([record], user('live-id', '2026-01-01T11:00:00Z'))).toBeNull();
  const reported = [{ path: 'C:\\app\\src\\a.ts', added: 1, removed: 0, created: false, deleted: false }];
  const card = turnCardFiles('C:\\app', reported, record);
  expect(card.files.map((file) => [file.path, file.byCommand ?? false])).toEqual([['C:\\app\\src\\a.ts', false], ['b.ts', true]]);
  expect(card.unclear.map((file) => file.path)).toEqual(['c.ts']);
  expect(card.extra('c.ts')[0].lines).toHaveLength(1);
  expect(turnCardFiles('C:/app/sub', [], record).files[0].path).toBe('C:/app/src/a.ts');
});
