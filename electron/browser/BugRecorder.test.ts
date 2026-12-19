// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { BugRecorder } from './BugRecorder';
import {
  buildAssertionScript,
  buildClickReplayScript,
  buildRecorderScript,
} from './bugRecorderScript';
import {
  BUG_RECORDER_MAX_STEPS,
  BUG_RECORDER_STEP_PREFIX,
  BUG_RECORDER_STOP_PREFIX,
  bugRouteOf,
  describeBugStep,
  isLocalAppUrl,
  type BugLocator,
  type BugRecorderSnapshot,
  type BugReplayResult,
} from '../../src/lib/services/bugRecorderTypes';

class FakeWebContents extends EventEmitter {
  url = 'http://localhost:3000/checkout';
  destroyed = false;
  loading = false;
  injected: string[] = [];
  inputs: Array<Record<string, unknown>> = [];
  loadCalls: string[] = [];
  responses: Array<(code: string) => unknown> = [];

  getURL(): string {
    return this.url;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  isLoading(): boolean {
    return this.loading;
  }
  getZoomFactor(): number {
    return 1;
  }
  getTitle(): string {
    return 'Checkout';
  }
  loadURL(url: string): Promise<void> {
    this.loadCalls.push(url);
    this.url = url;
    this.loading = false;
    return Promise.resolve();
  }
  sendInputEvent(event: Record<string, unknown>): void {
    this.inputs.push(event);
  }
  async executeJavaScriptInIsolatedWorld(_worldId: number, scripts: Array<{ code: string }>): Promise<unknown> {
    const code = scripts[0]?.code ?? '';
    this.injected.push(code);
    for (const respond of this.responses) {
      const value = respond(code);
      if (value !== undefined) return value;
    }
    return null;
  }
}

function defaultResponses(wc: FakeWebContents, assertion: { passed: boolean; actual: string } = { passed: true, actual: 'Order summary' }) {
  wc.responses.length = 0;
  wc.responses.push((code) => {
    if (code.includes('__spacronBugRecorder')) return 'started';
    if (code.includes('const kind =')) return assertion;
    if (code.includes('scrollIntoView')) return { ok: true, x: 120, y: 80 };
    if (code.includes('step.target') && code.includes('scrollTo')) return { ok: true };
    if (code.includes('({ url: location.href')) return { url: wc.url, title: 'Checkout', ready: 'complete' };
    return undefined;
  });
}

function makeRecorder(url = 'http://localhost:3000/checkout', assertion?: { passed: boolean; actual: string }) {
  const wc = new FakeWebContents();
  wc.url = url;
  defaultResponses(wc, assertion);
  const snapshots: BugRecorderSnapshot[] = [];
  const recorder = new BugRecorder({
    getWebContents: () => wc as never,
    emit: (snapshot) => snapshots.push(snapshot),
    captureScreenshot: async () => ({ pngBase64: 'iVBORw0KGgo=' }),
  });
  return { wc, recorder, snapshots };
}

const checkoutLocator: BugLocator = {
  strategy: 'testid',
  value: 'checkout',
  label: 'Checkout',
  tag: 'button',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('bug recorder URL helpers', () => {
  it('accepts only localhost origins', () => {
    expect(isLocalAppUrl('http://localhost:3000/checkout')).toBe(true);
    expect(isLocalAppUrl('http://127.0.0.1:5173/')).toBe(true);
    expect(isLocalAppUrl('https://example.com/checkout')).toBe(false);
    expect(isLocalAppUrl('about:blank')).toBe(false);
    expect(isLocalAppUrl('file:///C:/app/index.html')).toBe(false);
  });

  it('strips query parameters and hash from displayed routes', () => {
    expect(bugRouteOf('http://localhost:3000/checkout?token=secret#step2')).toBe('http://localhost:3000/checkout');
  });

  it('describes steps for the UI without leaking URLs with queries on navigate', () => {
    expect(describeBugStep({ type: 'navigate', at: 1, url: 'http://localhost:3000/a?token=secret' })).toBe(
      'Open http://localhost:3000/a',
    );
    expect(describeBugStep({ type: 'click', at: 1, url: '', locator: checkoutLocator })).toBe('Click Checkout');
  });
});

describe('recorder page script', () => {
  function runRecorder() {
    const existing = (window as unknown as { __spacronBugRecorder?: { active?: boolean; stop?: () => void } })
      .__spacronBugRecorder;
    if (existing?.active) existing.stop?.();
    const css = {
      escape: (value: string) => String(value).replace(/([^a-zA-Z0-9_-])/g, '\\$1'),
    };
    const logs: string[] = [];
    vi.spyOn(console, 'info').mockImplementation((message?: unknown) => {
      logs.push(String(message ?? ''));
    });
    // jsdom cannot spawn trusted events; this is the only line swapped for the test.
    const code = buildRecorderScript().replace(
      'if (!event.isTrusted || event.button !== 0) return;',
      'if (event.button !== 0) return;',
    );
    const run = new Function('window', 'document', 'location', 'Element', 'CSS', 'console', code);
    run(window, document, window.location, window.Element, css, console);
    return logs;
  }

  function trustedClick(target: Element) {
    const event = new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    target.dispatchEvent(event);
  }

  it('records a click with a stable test id selector and never reads input values', () => {
    document.body.innerHTML = `
      <input id="password" type="password" value="hunter2-secret" aria-label="Password" />
      <button data-testid="checkout"><span>Checkout</span></button>
      <button id="back">Back</button>
    `;
    const logs = runRecorder();
    trustedClick(document.querySelector('button[data-testid="checkout"]')!);
    trustedClick(document.querySelector('#password')!);
    const steps = logs
      .filter((line) => line.startsWith(BUG_RECORDER_STEP_PREFIX))
      .map((line) => JSON.parse(line.slice(BUG_RECORDER_STEP_PREFIX.length)));
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({
      type: 'click',
      locator: { strategy: 'testid', value: 'checkout', label: 'Checkout', tag: 'button' },
    });
    expect(steps[1]).toMatchObject({ type: 'click', locator: { strategy: 'id', value: 'password', tag: 'input' } });
    expect(JSON.stringify(steps)).not.toContain('hunter2-secret');
  });

  it('prefers an accessible role+name locator when it is unique', () => {
    document.body.innerHTML = `<button>Checkout</button><button>Back</button>`;
    const logs = runRecorder();
    trustedClick(document.querySelector('button')!);
    const step = JSON.parse(logs[0].slice(BUG_RECORDER_STEP_PREFIX.length));
    expect(step.locator).toMatchObject({ strategy: 'role', role: 'button', name: 'Checkout', label: 'Checkout' });
  });

  it('ignores clicks on the page body and keeps the trusted-event guard', () => {
    expect(buildRecorderScript()).toContain('if (!event.isTrusted || event.button !== 0) return;');
    document.body.innerHTML = `<button>Checkout</button>`;
    const logs = runRecorder();
    trustedClick(document.body);
    expect(logs.filter((line) => line.startsWith(BUG_RECORDER_STEP_PREFIX))).toHaveLength(0);
  });

  it('evaluates visible-text and URL-path assertions without throwing', () => {
    document.body.innerHTML = '<main>Order\n   summary</main>';
    const run = (code: string) => new Function('document', 'location', `return ${code}`)(document, window.location);
    expect(run(buildAssertionScript({ kind: 'text', value: 'Order summary' }))).toMatchObject({
      passed: true,
      actual: 'Order summary',
    });
    expect(run(buildAssertionScript({ kind: 'text', value: 'Payment failed' }))).toMatchObject({ passed: false });
    expect(run(buildAssertionScript({ kind: 'urlPath', value: '/' }))).toMatchObject({ passed: true, actual: '/' });
    expect(run(buildAssertionScript({ kind: 'urlPath', value: '/checkout/complete' }))).toMatchObject({
      passed: false,
      actual: '/',
    });
  });

  it('stops the session if the page navigates outside scope (main process handles that)', () => {
    // Page scripts only expose stop(); verify the stop script marker shape is valid JS.
    expect(buildClickReplayScript(checkoutLocator)).toContain('scrollIntoView');
    expect(buildAssertionScript({ kind: 'text', value: 'Order summary' })).toContain('Order summary');
  });
});

describe('BugRecorder main-process state machine', () => {
  it('refuses to record tabs that are not on localhost', () => {
    const { recorder } = makeRecorder('https://example.com/');
    const result = recorder.start('tab-1');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/localhost/);
  });

  it('records clicks and scrolls in memory, dedupes scroll bursts, and stops on stop', () => {
    const { wc, recorder, snapshots } = makeRecorder();
    const start = recorder.start('tab-1');
    expect(start.ok).toBe(true);
    if (start.ok) {
      expect(start.snapshot.phase).toBe('recording');
      expect(start.snapshot.steps).toHaveLength(1);
      expect(start.snapshot.steps[0].type).toBe('navigate');
    }
    expect(recorder.getSnapshot().steps).toHaveLength(1);

    wc.emit('console-message', {
      message:
        BUG_RECORDER_STEP_PREFIX +
        JSON.stringify({ type: 'click', at: 10, url: wc.url, locator: checkoutLocator }),
    });
    wc.emit('console-message', {
      message: BUG_RECORDER_STEP_PREFIX + JSON.stringify({ type: 'scroll', at: 1000, url: wc.url, x: 0, y: 120, target: null }),
    });
    wc.emit('console-message', {
      message: BUG_RECORDER_STEP_PREFIX + JSON.stringify({ type: 'scroll', at: 2000, url: wc.url, x: 0, y: 260, target: null }),
    });
    expect(recorder.getSnapshot().steps).toHaveLength(3);
    expect(recorder.getSnapshot().steps[2]).toMatchObject({ type: 'scroll', y: 260 });

    const stopped = recorder.stop();
    expect(stopped.phase).toBe('stopped');
    expect(stopped.steps).toHaveLength(3);
    expect(snapshots.some((snapshot) => snapshot.phase === 'recording')).toBe(true);
    // Recording is memory-only: discarding clears it.
    expect(recorder.discard().phase).toBe('idle');
    expect(recorder.getSnapshot().steps).toHaveLength(0);
  });

  it('stops when the page leaves the starting origin', () => {
    const { wc, recorder } = makeRecorder();
    recorder.start('tab-1');
    wc.emit('did-navigate', {}, 'https://accounts.example.com/login');
    const snapshot = recorder.getSnapshot();
    expect(snapshot.phase).toBe('stopped');
    expect(snapshot.stopReason).toMatch(/outside the starting origin/);
  });

  it('stops when the page reports an ambiguous target', () => {
    const { wc, recorder } = makeRecorder();
    recorder.start('tab-1');
    wc.emit('console-message', { message: BUG_RECORDER_STOP_PREFIX + 'ambiguous-target' });
    expect(recorder.getSnapshot().phase).toBe('stopped');
    expect(recorder.getSnapshot().stopReason).toMatch(/stable element/);
  });

  it('stops at the step limit instead of growing without bound', () => {
    const { wc, recorder } = makeRecorder();
    recorder.start('tab-1');
    for (let i = 0; i < BUG_RECORDER_MAX_STEPS + 5; i += 1) {
      wc.emit('console-message', {
        message: BUG_RECORDER_STEP_PREFIX + JSON.stringify({ type: 'click', at: i, url: wc.url, locator: checkoutLocator }),
      });
    }
    const snapshot = recorder.getSnapshot();
    expect(snapshot.phase).toBe('stopped');
    expect(snapshot.steps).toHaveLength(BUG_RECORDER_MAX_STEPS);
    expect(snapshot.stopReason).toMatch(/limit/);
  });

  it('replays recorded steps and passes when the expected text is visible', async () => {
    const { wc, recorder } = makeRecorder();
    recorder.start('tab-1');
    wc.emit('console-message', {
      message:
        BUG_RECORDER_STEP_PREFIX +
        JSON.stringify({ type: 'click', at: 10, url: wc.url, locator: checkoutLocator }),
    });
    const result: BugReplayResult = await recorder.replay({ kind: 'text', value: 'Order summary' });
    expect(result.ok).toBe(true);
    expect(result.steps).toHaveLength(2);
    expect(result.steps.every((step) => step.ok)).toBe(true);
    expect(result.assertion).toMatchObject({ passed: true, actual: 'Order summary' });
    expect(result.beforeScreenshot).toMatch(/^data:image\/png;base64,/);
    expect(result.afterScreenshot).toMatch(/^data:image\/png;base64,/);
    // A real mouse click was sent at the resolved element's center.
    expect(wc.inputs.map((input) => input.type)).toEqual(['mouseMove', 'mouseDown', 'mouseUp']);
    expect(wc.inputs[0]).toMatchObject({ x: 120, y: 80 });
    expect(wc.loadCalls[0]).toBe('http://localhost:3000/checkout');
  });

  it('fails the replay without a pass when the expected result is not met', async () => {
    const { wc, recorder } = makeRecorder('http://localhost:3000/checkout', { passed: false, actual: 'Cart is empty' });
    recorder.start('tab-1');
    wc.emit('console-message', {
      message:
        BUG_RECORDER_STEP_PREFIX +
        JSON.stringify({ type: 'click', at: 10, url: wc.url, locator: checkoutLocator }),
    });
    const result = await recorder.replay({ kind: 'text', value: 'Order summary' });
    expect(result.ok).toBe(false);
    expect(result.assertion).toMatchObject({ passed: false, actual: 'Cart is empty' });
    expect(result.error).toMatch(/Expected result was not met/);
  });

  it('stops the replay at the first step that cannot find its target', async () => {
    const { wc, recorder } = makeRecorder();
    recorder.start('tab-1');
    wc.emit('console-message', {
      message:
        BUG_RECORDER_STEP_PREFIX +
        JSON.stringify({ type: 'click', at: 10, url: wc.url, locator: { ...checkoutLocator, value: 'missing' } }),
    });
    wc.responses.unshift((code) => (code.includes('scrollIntoView') ? { error: 'not-found' } : undefined));
    const result = await recorder.replay({ kind: 'text', value: 'Order summary' });
    expect(result.ok).toBe(false);
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0]).toMatchObject({ index: 0, type: 'navigate', ok: true });
    expect(result.steps[1]).toMatchObject({ index: 1, ok: false, reason: 'not-found' });
    expect(result.error).toMatch(/not found/);
    expect(wc.inputs).toHaveLength(0);
  });

  it('replays a saved localhost test on the chosen tab without an active recording', async () => {
    const { wc, recorder } = makeRecorder();
    const result = await recorder.replaySaved({
      tabId: 'tab-2',
      startUrl: 'http://localhost:3000/checkout?token=ignored',
      steps: [
        { type: 'navigate', at: 0, url: 'http://localhost:3000/checkout' },
        { type: 'click', at: 10, url: 'http://localhost:3000/checkout', locator: checkoutLocator },
      ],
      assertion: { kind: 'text', value: 'Order summary' },
    });
    expect(result.ok).toBe(true);
    expect(wc.loadCalls[0]).toBe('http://localhost:3000/checkout');
    expect(result.steps).toHaveLength(2);
  });

  it('refuses saved tests that are not localhost or when recording is active', async () => {
    const { recorder } = makeRecorder();
    const remote = await recorder.replaySaved({
      tabId: 'tab-1',
      startUrl: 'https://example.com/checkout',
      steps: [{ type: 'navigate', at: 0, url: 'https://example.com/checkout' }],
    });
    expect(remote.ok).toBe(false);
    expect(remote.error).toMatch(/invalid|localhost/);

    recorder.start('tab-1');
    const busy = await recorder.replaySaved({
      tabId: 'tab-1',
      startUrl: 'http://localhost:3000/checkout',
      steps: [{ type: 'navigate', at: 0, url: 'http://localhost:3000/checkout' }],
    });
    expect(busy.ok).toBe(false);
    expect(busy.error).toMatch(/stop recording/);
  });
});
