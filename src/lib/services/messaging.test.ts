import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  runBotNow: vi.fn(),
  runs: [] as any[],
  log: { text: 'full log', reply: 'The build is green.' } as any,
  queue: [] as any[],
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('$lib/services/bots/bots', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return {
    bots: writable([{ id: 'b1', name: 'Helper', boxId: 'local' }]),
    fetchBotLog: async () => h.log,
    refreshBotState: async () => ({}),
    runBotNow: h.runBotNow,
    runsFor: () => h.runs,
  };
});

import { startMessaging } from './messaging';

const message = (id: string, extra = {}) => ({
  linkId: 'l1', botId: 'b1', platform: 'slack', userName: 'Ama', text: 'Is the build ok?', messageId: id, thread: '1.2', linkedAt: 500, ...extra,
});
const sent = () => h.invoke.mock.calls.filter(([command]) => command === 'messaging_send').map(([, args]) => args);

describe('messaging', () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.runs = [];
    h.queue = [];
    h.log = { text: 'full log', reply: 'The build is green.' };
    h.runBotNow.mockReset().mockImplementation(async () => {
      const id = `r${h.runBotNow.mock.calls.length}`;
      h.runs = [{ id, status: 'running' }, ...h.runs];
      return id;
    });
    h.invoke.mockReset().mockImplementation(async (command: string) => {
      if (command === 'messaging_take') return h.queue.splice(0);
      if (command === 'messaging_start' || command === 'messaging_status') {
        return { platforms: [{ platform: 'slack', status: 'connected', name: 'x', accountId: null, error: null }], links: [{ id: 'l1' }] };
      }
      return undefined;
    });
  });
  afterEach(() => { stop(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it('runs the bot and answers in the same thread', async () => {
    h.queue = [message('m1')];
    stop = startMessaging();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.runBotNow).toHaveBeenCalledWith('b1', '[From Ama on Slack] Is the build ok?', [], 500);
    expect(sent()).toEqual([]);
    h.runs[0].status = 'completed';
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent()).toEqual([{ linkId: 'l1', thread: '1.2', text: 'The build is green.' }]);
  });

  it('answers one message at a time', async () => {
    h.queue = [message('m1'), message('m2')];
    stop = startMessaging();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.runBotNow).toHaveBeenCalledTimes(1);
    h.runs[0].status = 'completed';
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.runBotNow).toHaveBeenCalledTimes(2);
  });

  it('keeps failure details out of the channel', async () => {
    h.queue = [message('m1')];
    stop = startMessaging();
    await vi.advanceTimersByTimeAsync(1_000);
    Object.assign(h.runs[0], { status: 'failed', detail: 'C:/Users/someone/secret' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].text).not.toContain('secret');
  });
});
