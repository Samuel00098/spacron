import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppPages } from './appPages';
import { DashEngine, type DashEngineWindow } from './dashEngine';

function createFakeWindow() {
  const listeners = new Map<string, ((...args: any[]) => void)[]>();
  const wcListeners = new Map<string, ((...args: any[]) => void)[]>();
  let destroyed = false;

  const sendMock = vi.fn<(...args: unknown[]) => void>();
  const win: DashEngineWindow & {
    crash(reason?: string): void;
    sendMock: typeof sendMock;
  } = {
    sendMock,
    webContents: {
      send: (...args: unknown[]) => sendMock(...args),
      isDestroyed: () => destroyed,
      setBackgroundThrottling: vi.fn(),
      on: (event, cb) => {
        const list = wcListeners.get(event) ?? [];
        list.push(cb);
        wcListeners.set(event, list);
      },
    },
    isDestroyed: () => destroyed,
    destroy: vi.fn(() => {
      if (destroyed) return;
      destroyed = true;
      for (const cb of listeners.get('closed') ?? []) cb();
    }),
    on: (event, cb) => {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    },
    crash(reason = 'crashed') {
      for (const cb of wcListeners.get('render-process-gone') ?? []) cb({}, { reason });
    },
  };
  return win;
}

describe('DashEngine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(opts: { idleCloseMs?: number; crashWindowMs?: number } = {}) {
    const pages = new AppPages();
    const mainPage = { send: vi.fn(), isDestroyed: vi.fn(() => false) };
    pages.attach('main', mainPage);
    const created: ReturnType<typeof createFakeWindow>[] = [];
    const updatePill = vi.fn(() => ({ shortcut: 'Alt+Shift+Space' }));
    const stopDaemonDesktop = vi.fn(async () => {});
    const closeDaemonAcp = vi.fn(async () => {});
    const wakeMainWindow = vi.fn();
    let clock = 1_000;

    const engine = new DashEngine({
      pages,
      createWindow: () => {
        const w = createFakeWindow();
        created.push(w);
        return w;
      },
      updatePill,
      stopDaemonDesktop,
      closeDaemonAcp,
      wakeMainWindow,
      idleCloseMs: opts.idleCloseMs ?? 15_000,
      crashWindowMs: opts.crashWindowMs ?? 30_000,
      now: () => clock,
    });
    engine.attachMain();
    return {
      pages, mainPage, created, engine, updatePill, stopDaemonDesktop, closeDaemonAcp, wakeMainWindow,
      advanceClock: (ms: number) => { clock += ms; },
    };
  }

  it('starts lazily when toggled on and closes when hidden and idle', () => {
    const { created, engine } = setup({ idleCloseMs: 5_000 });
    expect(created).toHaveLength(0);

    engine.toggle();
    expect(created).toHaveLength(1);
    const boot = engine.handleDashReady();
    expect(boot).toEqual({ enabled: true, focus: true, recover: false, theme: null });

    // Hide while busy: must stay alive until Dash reports idle.
    engine.handleDashState({ enabled: true, busy: true });
    engine.setEnabled(false);
    vi.advanceTimersByTime(10_000);
    expect(created[0].isDestroyed()).toBe(false);

    // Once idle, closes after the grace window.
    engine.handleDashState({ enabled: false, busy: false });
    vi.advanceTimersByTime(5_000);
    expect(created[0].isDestroyed()).toBe(true);
    expect(engine.isRunning()).toBe(false);
  });

  it('restarts once after a crash, stops daemon + ACP processes, and pauses on crash loop', async () => {
    const { created, engine, stopDaemonDesktop, closeDaemonAcp, updatePill, advanceClock } = setup();
    engine.setEnabled(true);
    engine.handleDashReady();
    engine.trackAcpStart(41);
    engine.trackAcpStart(42);

    // First crash: stops desktop, closes tracked ACP sessions, restarts ONCE with recover: true.
    created[0].crash('crashed');
    await Promise.resolve();
    expect(stopDaemonDesktop).toHaveBeenCalledTimes(1);
    expect(closeDaemonAcp).toHaveBeenCalledWith(41);
    expect(closeDaemonAcp).toHaveBeenCalledWith(42);
    expect(created).toHaveLength(2);
    expect(engine.handleDashReady().recover).toBe(true);

    // Second crash within 30s: pauses auto-restart and shows Restart button directly on pill.
    advanceClock(5_000);
    created[1].crash('oom');
    await Promise.resolve();
    expect(created).toHaveLength(2);
    expect(updatePill).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'Dash stopped',
      buttons: [expect.objectContaining({ id: 'restart-engine', label: 'Restart' })],
    }));

    // User clicks Restart on the pill: resets and starts cleanly with recovery.
    engine.handlePillAction({ id: 'restart-engine' });
    expect(created).toHaveLength(3);
    expect(engine.handleDashReady().recover).toBe(true);
  });

  it('lets the pill Stop button stop the daemon directly when the engine is not ready', async () => {
    const { engine, stopDaemonDesktop, closeDaemonAcp } = setup();
    engine.setEnabled(true);
    engine.trackAcpStart(99);
    // Engine window has not reported ready yet (e.g. restarting or hung).
    engine.handlePillAction({ id: 'stop' });
    await Promise.resolve();
    expect(stopDaemonDesktop).toHaveBeenCalledTimes(1);
    expect(closeDaemonAcp).toHaveBeenCalledWith(99);
  });

  it('buffers host requests while main is detached and delivers them when main reattaches', () => {
    const { engine, mainPage, wakeMainWindow } = setup();
    engine.detachMain();
    const openReq = { kind: 'openChat' as const, payload: { recordId: 'rec-1', bundle: { record: { id: 'rec-1' } } } };
    engine.handleHostRequest(openReq);
    expect(wakeMainWindow).toHaveBeenCalledTimes(1);
    expect(mainPage.send).not.toHaveBeenCalledWith('spacron:event', 'dash:host-request', openReq);

    engine.attachMain();
    expect(mainPage.send).toHaveBeenCalledWith('spacron:event', 'dash:host-request', openReq);
  });

  it('ignores pre-ready state reports so a cold first toggle opens the pill on click 1', () => {
    const { created, engine } = setup();
    engine.toggle();
    expect(created).toHaveLength(1);
    expect(engine.getState().enabled).toBe(true);

    // Simulate a stale localStorage report arriving before dash.ready().
    engine.handleDashState({ enabled: false, shortcut: null, busy: false });
    expect(engine.getState().enabled).toBe(true);

    const boot = engine.handleDashReady();
    expect(boot).toEqual({ enabled: true, focus: true, recover: false, theme: null });
  });
});
