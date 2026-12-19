import type { WebContents } from 'electron';
import {
  BUG_RECORDER_MAX_STEPS,
  BUG_RECORDER_STEP_PREFIX,
  BUG_RECORDER_STOP_PREFIX,
  BUG_RECORDER_WORLD_ID,
  describeBugStep,
  isLocalAppUrl,
  sanitizeBugReplaySavedRequest,
  type BugAssertion,
  type BugRecordedStep,
  type BugRecorderSnapshot,
  type BugRecorderStartResult,
  type BugReplayAssertionResult,
  type BugReplayResult,
  type BugReplayStepResult,
} from '../../src/lib/services/bugRecorderTypes';
import {
  buildAssertionScript,
  buildClickReplayScript,
  buildPageInfoScript,
  buildRecorderScript,
  buildScrollReplayScript,
  buildStopRecorderScript,
} from './bugRecorderScript';

const DEFAULT_REPLAY_TIMEOUT_MS = 60_000;
const LOAD_TIMEOUT_MS = 8_000;
const CLICK_SETTLE_MS = 350;
const SCROLL_SETTLE_MS = 150;

interface RecorderSession {
  tabId: string;
  startUrl: string;
  origin: string;
  steps: BugRecordedStep[];
  startedAt: number;
  active: boolean;
  stopReason: string | null;
  lastUrl: string;
  detach: () => void;
}

export interface BugRecorderDeps {
  getWebContents: (tabId: string) => WebContents | null;
  /** Broadcast a snapshot to the shell (renderer). */
  emit: (snapshot: BugRecorderSnapshot) => void;
  captureScreenshot?: (tabId: string) => Promise<{ pngBase64: string } | null>;
}

const EMPTY_SNAPSHOT: BugRecorderSnapshot = {
  phase: 'idle',
  tabId: null,
  startUrl: '',
  steps: [],
  startedAt: null,
  stopReason: null,
};

function snapshotOf(session: RecorderSession): BugRecorderSnapshot {
  return {
    phase: session.active ? 'recording' : 'stopped',
    tabId: session.tabId,
    startUrl: session.startUrl,
    steps: session.steps.slice(),
    startedAt: session.startedAt,
    stopReason: session.stopReason,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return url;
  }
}

function failureResult(error: string): BugReplayResult {
  const now = Date.now();
  return {
    ok: false,
    startedAt: now,
    finishedAt: now,
    steps: [],
    assertion: null,
    finalUrl: '',
    beforeScreenshot: null,
    afterScreenshot: null,
    error: `Could not replay: ${error}`,
  };
}

/**
 * Local, in-memory bug recording + replay for one Electron browser tab.
 *
 * Design constraints (see docs/spacron-verification-plan.md):
 * - Zero model calls: everything is local DOM scripting and input events.
 * - Recordings live in memory only, one session at a time.
 * - Only one localhost origin, clicks + scrolls, no form values or network data.
 * - Any ambiguity, unsupported target, out-of-origin navigation or timeout stops
 *   the run instead of guessing.
 */
export class BugRecorder {
  private session: RecorderSession | null = null;
  private snapshot: BugRecorderSnapshot = EMPTY_SNAPSHOT;

  constructor(private readonly deps: BugRecorderDeps) {}

  getSnapshot(): BugRecorderSnapshot {
    return this.snapshot;
  }

  start(tabId: string): BugRecorderStartResult {
    const wc = this.deps.getWebContents(tabId);
    if (!wc || wc.isDestroyed()) {
      return { ok: false, error: 'The selected preview tab is not available.' };
    }
    const currentUrl = wc.getURL();
    if (!isLocalAppUrl(currentUrl)) {
      return {
        ok: false,
        error: 'Record Bug works on localhost preview tabs only. Open your local app first.',
      };
    }

    if (this.session) this.teardown(this.session);

    const now = Date.now();
    const session: RecorderSession = {
      tabId,
      startUrl: currentUrl,
      origin: new URL(currentUrl).origin,
      steps: [{ type: 'navigate', at: now, url: currentUrl }],
      startedAt: now,
      active: true,
      stopReason: null,
      lastUrl: currentUrl,
      detach: () => {},
    };
    this.session = session;
    this.attach(session, wc);
    void this.inject(session, buildRecorderScript());
    this.setSnapshot(snapshotOf(session));
    return { ok: true, snapshot: this.snapshot };
  }

  /** Stop capturing but keep the recorded steps for review/replay. */
  stop(): BugRecorderSnapshot {
    const session = this.session;
    if (!session) return this.snapshot;
    if (session.active) this.finish(session, null);
    return this.snapshot;
  }

  /** Stop and forget the recording. */
  discard(): BugRecorderSnapshot {
    const session = this.session;
    if (session) {
      if (session.active) this.finish(session, null, false);
      this.session = null;
    }
    this.setSnapshot(EMPTY_SNAPSHOT);
    return this.snapshot;
  }

  dispose(): void {
    if (this.session?.active) this.finish(this.session, null, false);
    this.session = null;
    this.setSnapshot(EMPTY_SNAPSHOT);
  }

  async replay(assertion: BugAssertion, timeoutMs = DEFAULT_REPLAY_TIMEOUT_MS): Promise<BugReplayResult> {
    const session = this.session;
    if (!session) return failureResult('there is no recording yet.');
    if (session.active) this.stop();
    return this.runReplay(
      { tabId: session.tabId, startUrl: session.startUrl, steps: session.steps.slice() },
      assertion,
      timeoutMs,
    );
  }

  /**
   * Replay a saved test (validated, local-origin only) on a chosen preview tab.
   * Leaves any current in-memory recording untouched; refuses while recording.
   */
  async replaySaved(rawInput: unknown, timeoutMs = DEFAULT_REPLAY_TIMEOUT_MS): Promise<BugReplayResult> {
    if (this.session?.active) {
      return failureResult('stop recording before replaying a saved test.');
    }
    const request = sanitizeBugReplaySavedRequest(rawInput);
    if (!request) return failureResult('the saved test is invalid or is not a localhost recording.');
    return this.runReplay(
      { tabId: request.tabId, startUrl: request.startUrl, steps: request.steps },
      request.assertion ?? { kind: 'text', value: '' },
      timeoutMs,
    );
  }

  private async runReplay(
    plan: { tabId: string; startUrl: string; steps: BugRecordedStep[] },
    assertion: BugAssertion,
    timeoutMs: number,
  ): Promise<BugReplayResult> {
    const wc = this.deps.getWebContents(plan.tabId);
    if (!wc || wc.isDestroyed()) return failureResult('the preview tab has closed.');

    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const stepResults: BugReplayStepResult[] = [];
    let error: string | undefined;
    let beforeScreenshot: string | null = null;
    let afterScreenshot: string | null = null;
    let assertionResult: BugReplayAssertionResult | null = null;
    let finalUrl = '';

    const capture = async (): Promise<string | null> => {
      if (!this.deps.captureScreenshot) return null;
      try {
        const shot = await this.deps.captureScreenshot(plan.tabId);
        return shot?.pngBase64 ? `data:image/png;base64,${shot.pngBase64}` : null;
      } catch {
        return null;
      }
    };

    const fail = (index: number, step: BugRecordedStep, reason: string, detail?: string): void => {
      stepResults.push({
        index,
        type: step.type,
        label: describeBugStep(step),
        ok: false,
        reason,
        detail,
      });
    };

    try {
      // Reset to the starting URL before replaying.
      const loaded = await this.loadAndWait(wc, plan.startUrl, Math.min(LOAD_TIMEOUT_MS, Math.max(1000, deadline - Date.now())));
      if (!loaded) {
        error = 'The starting page did not finish loading.';
      } else {
        await delay(250);
        beforeScreenshot = await capture();
      }

      if (!error) {
        for (let index = 0; index < plan.steps.length; index += 1) {
          const step = plan.steps[index];
          if (Date.now() > deadline) {
            error = 'Replay timed out.';
            break;
          }
          if (step.type === 'navigate') {
            const current = wc.getURL();
            if (normalizeUrl(current) !== normalizeUrl(step.url)) {
              const ok = await this.loadAndWait(
                wc,
                step.url,
                Math.min(LOAD_TIMEOUT_MS, Math.max(1000, deadline - Date.now())),
              );
              if (!ok) {
                fail(index, step, 'load-timeout', 'The page did not finish loading.');
                break;
              }
              await delay(200);
            }
            stepResults.push({ index, type: step.type, label: describeBugStep(step), ok: true });
            continue;
          }
          if (step.type === 'scroll') {
            const outcome = await this.execute(wc, buildScrollReplayScript(step));
            if (!outcome || outcome.ok !== true) {
              fail(index, step, this.errorReason(outcome), this.errorDetail(outcome));
              break;
            }
            await delay(SCROLL_SETTLE_MS);
            stepResults.push({ index, type: step.type, label: describeBugStep(step), ok: true });
            continue;
          }
          // click
          const outcome = await this.execute(wc, buildClickReplayScript(step.locator));
          if (!outcome || outcome.ok !== true || typeof outcome.x !== 'number' || typeof outcome.y !== 'number') {
            fail(index, step, this.errorReason(outcome), this.errorDetail(outcome));
            break;
          }
          const zoom = wc.getZoomFactor() || 1;
          const x = Math.round(outcome.x * zoom);
          const y = Math.round(outcome.y * zoom);
          wc.sendInputEvent({ type: 'mouseMove', x, y });
          wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
          wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
          await delay(120);
          if (!wc.isDestroyed() && wc.isLoading()) {
            await this.waitForLoadStop(wc, Math.min(LOAD_TIMEOUT_MS, Math.max(500, deadline - Date.now())));
          }
          await delay(CLICK_SETTLE_MS);
          stepResults.push({ index, type: step.type, label: describeBugStep(step), ok: true });
        }
      }

      if (!error && assertion && assertion.value.trim()) {
        const outcome = await this.execute(wc, buildAssertionScript(assertion));
        const passed = Boolean(outcome && outcome.passed === true);
        assertionResult = {
          kind: assertion.kind,
          value: assertion.value,
          passed,
          actual: typeof outcome?.actual === 'string' ? outcome.actual : '',
          detail: outcome?.error ? String(outcome.error) : undefined,
        };
      }

      const info = await this.execute(wc, buildPageInfoScript());
      finalUrl = typeof info?.url === 'string' ? info.url : wc.getURL();
      afterScreenshot = await capture();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }

    const finishedAt = Date.now();
    const ok =
      !error &&
      stepResults.length === plan.steps.length &&
      stepResults.every((result) => result.ok) &&
      (assertionResult === null || assertionResult.passed);

    const result: BugReplayResult = {
      ok,
      startedAt,
      finishedAt,
      steps: stepResults,
      assertion: assertionResult,
      finalUrl,
      beforeScreenshot,
      afterScreenshot,
      ...(error ? { error } : {}),
    };
    if (!ok && !result.error) {
      // Make the result self-explanatory in the UI without inventing a cause.
      const failed = stepResults.find((step) => !step.ok);
      if (failed) {
        result.error = `Stopped at step ${failed.index + 1}: ${this.humanReason(failed.reason)}.`;
      } else if (stepResults.length < plan.steps.length) {
        result.error = 'Stopped before all steps ran.';
      } else if (assertionResult && !assertionResult.passed) {
        result.error = 'Expected result was not met.';
      }
    }
    return result;
  }

  private setSnapshot(snapshot: BugRecorderSnapshot): void {
    this.snapshot = snapshot;
    this.deps.emit(snapshot);
  }

  private attach(session: RecorderSession, wc: WebContents): void {
    const cleanups: Array<() => void> = [];

    const onConsole = (details: { message?: string }): void => {
      const message = details?.message ?? '';
      if (message.startsWith(BUG_RECORDER_STEP_PREFIX)) {
        if (!session.active) return;
        const raw = message.slice(BUG_RECORDER_STEP_PREFIX.length);
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }
        if (parsed && typeof parsed === 'object' && typeof (parsed as { type?: unknown }).type === 'string') {
          this.pushStep(session, parsed as BugRecordedStep);
        }
        return;
      }
      if (message.startsWith(BUG_RECORDER_STOP_PREFIX)) {
        if (!session.active) return;
        const code = message.slice(BUG_RECORDER_STOP_PREFIX.length).trim();
        this.finish(session, this.stopReasonForCode(code));
      }
    };

    const onNavigate = (_event: unknown, url: string, third?: unknown): void => {
      // did-navigate-in-page passes isMainFrame as the third argument; ignore iframes.
      if (third === false) return;
      this.handleNavigation(session, url);
    };

    const onFinishLoad = (): void => {
      if (!session.active) return;
      const url = wc.getURL();
      if (!isLocalAppUrl(url) || this.originOf(url) !== session.origin) {
        this.finish(session, 'Stopped: the page navigated outside the starting origin.');
        return;
      }
      session.lastUrl = url;
      void this.inject(session, buildRecorderScript());
    };

    const onDestroyed = (): void => {
      if (session.active) this.finish(session, 'Stopped: the preview tab was closed.', false);
    };

    wc.on('console-message', onConsole);
    wc.on('did-navigate', onNavigate);
    wc.on('did-navigate-in-page', onNavigate);
    wc.on('did-finish-load', onFinishLoad);
    wc.on('destroyed', onDestroyed);
    cleanups.push(() => {
      try {
        wc.removeListener('console-message', onConsole);
        wc.removeListener('did-navigate', onNavigate);
        wc.removeListener('did-navigate-in-page', onNavigate);
        wc.removeListener('did-finish-load', onFinishLoad);
        wc.removeListener('destroyed', onDestroyed);
      } catch {
        // wc already destroyed
      }
    });
    session.detach = () => {
      for (const cleanup of cleanups) cleanup();
      cleanups.length = 0;
    };
  }

  private handleNavigation(session: RecorderSession, url: string): void {
    if (!session.active) return;
    if (!url || url === session.lastUrl) return;
    if (!isLocalAppUrl(url) || this.originOf(url) !== session.origin) {
      session.lastUrl = url;
      this.finish(session, 'Stopped: the page navigated outside the starting origin.');
      return;
    }
    session.lastUrl = url;
    this.pushStep(session, { type: 'navigate', at: Date.now(), url });
  }

  private pushStep(session: RecorderSession, step: BugRecordedStep): void {
    if (!session.active) return;
    if (session.steps.length >= BUG_RECORDER_MAX_STEPS) {
      this.finish(session, `Recording limit reached (${BUG_RECORDER_MAX_STEPS} steps).`);
      return;
    }
    if (step.type === 'scroll') {
      const last = session.steps[session.steps.length - 1];
      if (
        last &&
        last.type === 'scroll' &&
        step.at - last.at < 2500 &&
        this.scrollKey(last) === this.scrollKey(step)
      ) {
        session.steps[session.steps.length - 1] = step;
        this.setSnapshot(snapshotOf(session));
        return;
      }
    }
    session.steps.push(step);
    this.setSnapshot(snapshotOf(session));
  }

  private scrollKey(step: Extract<BugRecordedStep, { type: 'scroll' }>): string {
    return step.target ? `${step.target.strategy}:${step.target.value}` : 'window';
  }

  private finish(session: RecorderSession, reason: string | null, injectStop = true): void {
    if (!session.active) return;
    session.active = false;
    session.stopReason = reason;
    session.detach();
    if (injectStop) {
      const wc = this.deps.getWebContents(session.tabId);
      if (wc && !wc.isDestroyed()) void this.inject(session, buildStopRecorderScript());
    }
    if (this.session === session) this.setSnapshot(snapshotOf(session));
  }

  private teardown(session: RecorderSession): void {
    if (session.active) this.finish(session, null, false);
    session.detach();
  }

  private stopReasonForCode(code: string): string {
    if (code === 'ambiguous-target') return 'Stopped: that click could not be matched to one stable element.';
    if (code === 'unsupported-target') return 'Stopped: that click targets an element the recorder cannot reach.';
    if (code === 'limit') return `Recording limit reached (${BUG_RECORDER_MAX_STEPS} steps).`;
    return 'Recording stopped by the page.';
  }

  private originOf(url: string): string {
    try {
      return new URL(url).origin;
    } catch {
      return '';
    }
  }

  private async inject(session: RecorderSession, code: string): Promise<void> {
    const wc = this.deps.getWebContents(session.tabId);
    if (!wc || wc.isDestroyed()) return;
    try {
      await wc.executeJavaScriptInIsolatedWorld(BUG_RECORDER_WORLD_ID, [{ code }]);
    } catch {
      // Page may be mid-navigation; did-finish-load retries injection.
    }
  }

  private async execute(wc: WebContents, code: string): Promise<Record<string, unknown> | null> {
    if (wc.isDestroyed()) return null;
    try {
      const result = await wc.executeJavaScriptInIsolatedWorld(BUG_RECORDER_WORLD_ID, [{ code }]);
      return result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
    } catch (err) {
      return { error: 'script-failed', detail: err instanceof Error ? err.message : String(err) };
    }
  }

  private errorReason(outcome: Record<string, unknown> | null): string {
    const error = typeof outcome?.error === 'string' ? outcome.error : 'not-found';
    return error;
  }

  private errorDetail(outcome: Record<string, unknown> | null): string | undefined {
    if (!outcome) return undefined;
    const parts: string[] = [];
    if (typeof outcome.coveredBy === 'string' && outcome.coveredBy) parts.push(`covered by <${outcome.coveredBy}>`);
    if (typeof outcome.count === 'number') parts.push(`${outcome.count} matches`);
    if (typeof outcome.detail === 'string' && outcome.detail) parts.push(outcome.detail);
    return parts.length ? parts.join(', ') : undefined;
  }

  private humanReason(reason?: string): string {
    switch (reason) {
      case 'not-found':
        return 'the target element was not found';
      case 'ambiguous':
        return 'the target matched more than one element';
      case 'not-visible':
        return 'the target element is not visible';
      case 'covered':
        return 'the target element is covered by another element';
      case 'load-timeout':
        return 'the page did not finish loading';
      case 'invalid-locator':
      case 'script-failed':
        return 'the step could not be executed';
      default:
        return reason || 'the step failed';
    }
  }

  private async loadAndWait(wc: WebContents, url: string, timeoutMs: number): Promise<boolean> {
    if (wc.isDestroyed()) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const load = wc.loadURL(url);
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), Math.max(500, timeoutMs));
      });
      const outcome = await Promise.race([
        load.then(() => 'loaded' as const).catch(() => 'failed' as const),
        timeout,
      ]);
      if (outcome !== 'loaded') return false;
      await this.waitForLoadStop(wc, Math.min(LOAD_TIMEOUT_MS, Math.max(500, timeoutMs)));
      return true;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private waitForLoadStop(wc: WebContents, timeoutMs: number): Promise<boolean> {
    if (wc.isDestroyed() || !wc.isLoading()) return Promise.resolve(!wc.isDestroyed());
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          wc.removeListener('did-stop-loading', onStop);
          wc.removeListener('did-fail-load', onFail);
          wc.removeListener('destroyed', onDestroyed);
        } catch {
          // wc already destroyed
        }
        resolve(ok);
      };
      const onStop = (): void => done(true);
      const onFail = (): void => done(true);
      const onDestroyed = (): void => done(false);
      const timer = setTimeout(() => done(false), Math.max(250, timeoutMs));
      wc.once('did-stop-loading', onStop);
      wc.once('did-fail-load', onFail);
      wc.once('destroyed', onDestroyed);
    });
  }
}
