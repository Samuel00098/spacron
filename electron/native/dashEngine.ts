import type { AppPages } from './appPages';

export interface DashThemeColors {
  bg: string;
  fg: string;
  accent?: string;
}

export interface DashRuntimeState {
  enabled: boolean;
  shortcut: string | null;
  busy: boolean;
}

export interface DashBootstrap {
  enabled: boolean;
  focus: boolean;
  recover: boolean;
  theme: DashThemeColors | null;
}

export interface DashHostRequest {
  kind: 'openChat' | 'openSettings' | 'showError' | 'voiceHistory';
  payload: Record<string, unknown>;
}

/** Minimal window contract so DashEngine can be tested without real Electron windows. */
export interface DashEngineWindow {
  webContents: {
    send(channel: string, ...args: unknown[]): void;
    isDestroyed(): boolean;
    setBackgroundThrottling(allowed: boolean): void;
    on(event: 'render-process-gone', listener: (_e: unknown, details: { reason: string }) => void): void;
  };
  isDestroyed(): boolean;
  destroy(): void;
  on(event: 'closed', listener: () => void): void;
}

export interface DashEngineDeps {
  pages: AppPages;
  createWindow: () => DashEngineWindow;
  updatePill: (state: Record<string, unknown> | null) => { shortcut: string | null };
  stopDaemonDesktop: () => Promise<void>;
  closeDaemonAcp: (id: number) => Promise<void>;
  wakeMainWindow: () => void;
  /** Grace period before closing the hidden window once the pill is hidden and idle. */
  idleCloseMs?: number;
  /** Crash-loop window: a second crash inside this window pauses auto-restart. */
  crashWindowMs?: number;
  now?: () => number;
}

const DEFAULT_IDLE_CLOSE_MS = 15_000;
const DEFAULT_CRASH_WINDOW_MS = 30_000;

/**
 * Owns the hidden `dash.html` window that runs Dash independently of Spacron's
 * main window (docs/dash-process-plan.md).
 *
 * - Starts lazily when the pill is shown and closes when hidden + idle.
 * - Tracks every daemon ACP process spawned by Dash so a crash or emergency
 *   stop kills them and stops desktop control directly from the main process.
 * - Restarts once after a crash so Dash can offer to continue (never repeating
 *   a click on its own); pauses cleanly if it crashes twice in a row.
 * - Buffers host requests (`openChat`, `openSettings`, `voiceHistory`) while
 *   the main window is hidden, reloading, or recovering from a crash.
 */
export class DashEngine {
  private win: DashEngineWindow | null = null;
  private ready = false;
  private disposing = false;
  private enabled = false;
  private shortcut: string | null = null;
  private busy = false;
  private theme: DashThemeColors | null = null;
  private pendingFocus = false;
  private pendingRecover = false;
  private pendingPillActions: Array<{ id: string; text?: string }> = [];
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly acpIds = new Set<number>();
  private lastCrashAt = 0;
  private crashesInWindow = 0;
  private pausedByCrashLoop = false;
  private mainAttached = false;
  private readonly pendingHostRequests: DashHostRequest[] = [];
  private readonly idleCloseMs: number;
  private readonly crashWindowMs: number;
  private readonly now: () => number;

  constructor(private readonly deps: DashEngineDeps) {
    this.idleCloseMs = deps.idleCloseMs ?? DEFAULT_IDLE_CLOSE_MS;
    this.crashWindowMs = deps.crashWindowMs ?? DEFAULT_CRASH_WINDOW_MS;
    this.now = deps.now ?? Date.now;
  }

  getState(): DashRuntimeState {
    return { enabled: this.enabled, shortcut: this.shortcut, busy: this.busy };
  }

  isRunning(): boolean {
    return Boolean(this.win && !this.win.isDestroyed());
  }

  isReady(): boolean {
    return this.ready && this.isRunning();
  }

  /** Called by the main window on startup or after a reload. */
  attachMain(): DashRuntimeState {
    this.mainAttached = true;
    this.flushHostRequests();
    return this.getState();
  }

  /** Called when the main window reloads or crashes so host requests queue cleanly. */
  detachMain(): void {
    this.mainAttached = false;
  }

  toggle(): void {
    if (this.enabled) {
      this.setEnabled(false, false);
    } else {
      this.setEnabled(true, true);
    }
  }

  setEnabled(on: boolean, focus = false): void {
    this.enabled = on;
    if (on) {
      this.pausedByCrashLoop = false;
      this.clearIdleTimer();
      if (focus) this.pendingFocus = true;
      if (this.isReady()) {
        this.sendToDash('dash:command', { type: 'set-enabled', enabled: true, focus });
        this.pendingFocus = false;
      } else {
        this.ensureWindow();
      }
    } else {
      this.pendingFocus = false;
      this.pendingRecover = false;
      this.pendingPillActions.length = 0;
      if (this.pausedByCrashLoop) {
        this.pausedByCrashLoop = false;
        this.deps.updatePill(null);
      }
      if (this.isReady()) {
        this.sendToDash('dash:command', { type: 'set-enabled', enabled: false, focus: false });
      } else {
        this.deps.updatePill(null);
      }
      this.maybeScheduleIdleClose();
    }
    this.notifyMainState();
  }

  setTheme(theme: DashThemeColors | null): void {
    this.theme = theme;
    if (this.isReady()) {
      this.sendToDash('dash:command', { type: 'set-theme', theme });
    }
  }

  syncSettings(kind: string): void {
    if (this.isReady()) {
      this.sendToDash('dash:command', { type: 'sync-settings', kind });
    }
  }

  /** Called by `dash.html` once its listeners are wired. Returns its bootstrap state. */
  handleDashReady(): DashBootstrap {
    this.ready = true;
    const bootstrap: DashBootstrap = {
      enabled: this.enabled,
      focus: this.pendingFocus,
      recover: this.pendingRecover,
      theme: this.theme,
    };
    this.pendingFocus = false;
    this.pendingRecover = false;
    const queued = this.pendingPillActions.splice(0);
    if (queued.length > 0) {
      // Deliver on the next turn so dash.html finishes awaiting ready() and
      // attaches its pill:action listener before replaying queued clicks.
      setTimeout(() => {
        if (!this.isReady()) return;
        for (const action of queued) {
          this.sendToDash('pill:action', action);
        }
      }, 0);
    }
    this.maybeScheduleIdleClose();
    return bootstrap;
  }

  /** Called by `dash.html` whenever enabled/shortcut/busy changes. */
  handleDashState(state: Partial<DashRuntimeState>): void {
    // Ignore pre-bootstrap reports sent before dash.html adopts handleDashReady();
    // otherwise stale localStorage state (enabled: false) would clobber the first toggle.
    if (!this.ready) return;
    if (typeof state.enabled === 'boolean') this.enabled = state.enabled;
    if (state.shortcut === null || typeof state.shortcut === 'string') this.shortcut = state.shortcut;
    if (typeof state.busy === 'boolean') this.busy = state.busy;
    this.notifyMainState();
    this.maybeScheduleIdleClose();
  }

  /** Forward a host request from Dash (`openChat`, `openSettings`, `showError`, `voiceHistory`) to main. */
  handleHostRequest(request: DashHostRequest): void {
    if (request.kind === 'openChat' || request.kind === 'openSettings') {
      this.deps.wakeMainWindow();
    }
    if (this.mainAttached && this.deps.pages.sendTo('main', 'dash:host-request', request)) {
      return;
    }
    this.pendingHostRequests.push(request);
  }

  /** Route a click/action from the AgentPill window. */
  handlePillAction(action: { id: string; text?: string }): void {
    if (this.pausedByCrashLoop) {
      if (action.id === 'restart-engine') {
        this.pausedByCrashLoop = false;
        this.crashesInWindow = 0;
        this.pendingRecover = true;
        this.ensureWindow();
      } else if (action.id === 'close') {
        this.setEnabled(false, false);
      } else if (action.id === 'stop') {
        void this.emergencyStop();
      }
      return;
    }
    // If the engine is dead or still restarting, the pill's Stop button must
    // still stop the daemon directly (docs/dash-process-plan.md).
    if (action.id === 'stop' && !this.isReady()) {
      void this.emergencyStop();
      return;
    }
    if (this.isReady()) {
      this.sendToDash('pill:action', action);
    } else if (this.enabled) {
      this.pendingPillActions.push(action);
      this.ensureWindow();
    }
  }

  trackAcpStart(id: number): void {
    if (Number.isFinite(id)) this.acpIds.add(id);
  }

  trackAcpClose(id: number): void {
    this.acpIds.delete(id);
  }

  /** Stop desktop control and close every ACP agent spawned by Dash. */
  async emergencyStop(): Promise<void> {
    const ids = [...this.acpIds];
    this.acpIds.clear();
    await Promise.allSettled([
      this.deps.stopDaemonDesktop(),
      ...ids.map((id) => this.deps.closeDaemonAcp(id)),
    ]);
  }

  dispose(): void {
    this.disposing = true;
    this.clearIdleTimer();
    this.ready = false;
    this.pendingPillActions.length = 0;
    this.pendingHostRequests.length = 0;
    const win = this.win;
    this.win = null;
    if (win) {
      this.deps.pages.detach('dash', win.webContents);
      if (!win.isDestroyed()) win.destroy();
    }
  }

  private ensureWindow(): void {
    if (this.disposing || this.isRunning()) return;
    this.ready = false;
    const win = this.deps.createWindow();
    this.win = win;
    const page = win.webContents;
    this.deps.pages.attach('dash', page);

    page.on('render-process-gone', (_e, details) => {
      if (this.disposing || this.win !== win) return;
      if (details?.reason === 'clean-exit') return;
      this.handleCrash(win);
    });

    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.ready = false;
      }
      this.deps.pages.detach('dash', page);
    });
  }

  private handleCrash(crashedWin: DashEngineWindow): void {
    const page = crashedWin.webContents;
    this.win = null;
    this.ready = false;
    this.busy = false;
    this.deps.pages.detach('dash', page);
    if (!crashedWin.isDestroyed()) crashedWin.destroy();
    // Stop any in-flight desktop lease and orphaned CLI agents immediately.
    void this.emergencyStop();
    this.notifyMainState();

    if (!this.enabled) return;

    const now = this.now();
    if (now - this.lastCrashAt < this.crashWindowMs) {
      this.crashesInWindow += 1;
    } else {
      this.crashesInWindow = 1;
    }
    this.lastCrashAt = now;

    if (this.crashesInWindow >= 2) {
      this.pausedByCrashLoop = true;
      this.deps.updatePill({
        phase: 'done',
        title: 'Dash stopped',
        text: 'Dash stopped unexpectedly twice and was paused. Click Restart to try again.',
        buttons: [{ id: 'restart-engine', label: 'Restart', primary: true }],
        closeLabel: 'Hide the pill',
        ...(this.theme ? { theme: this.theme } : {}),
      });
      return;
    }

    // Restart once automatically; Dash offers to continue without auto-repeating clicks.
    this.pendingRecover = true;
    this.ensureWindow();
  }

  private maybeScheduleIdleClose(): void {
    this.clearIdleTimer();
    if (this.disposing || this.enabled || this.busy || !this.isRunning()) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.disposing || this.enabled || this.busy) return;
      const win = this.win;
      this.win = null;
      this.ready = false;
      if (win) {
        this.deps.pages.detach('dash', win.webContents);
        if (!win.isDestroyed()) win.destroy();
      }
    }, this.idleCloseMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private sendToDash(event: string, payload: unknown): void {
    this.deps.pages.sendTo('dash', event, payload);
  }

  private notifyMainState(): void {
    this.deps.pages.sendTo('main', 'dash:state', this.getState());
  }

  private flushHostRequests(): void {
    while (this.pendingHostRequests.length > 0 && this.mainAttached) {
      const next = this.pendingHostRequests[0];
      if (!this.deps.pages.sendTo('main', 'dash:host-request', next)) break;
      this.pendingHostRequests.shift();
    }
  }
}
