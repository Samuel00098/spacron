/**
 * Shared types + channel markers for the local Record Bug / replay feature.
 *
 * Zero model calls: everything here is local in-memory recording and replay.
 * Imported by both the Electron main process (electron/browser/BugRecorder.ts)
 * and the renderer store. Keep this file dependency-free so the Electron
 * bundle can inline it without pulling any frontend modules.
 */

export const BUG_RECORDER_WORLD_ID = 779;
export const BUG_RECORDER_STEP_PREFIX = '__SPACRON_BUG_STEP__:';
export const BUG_RECORDER_STOP_PREFIX = '__SPACRON_BUG_STOP__:';
export const BUG_RECORDER_MAX_STEPS = 40;

export type BugLocatorStrategy = 'testid' | 'id' | 'role' | 'css';

export interface BugLocator {
  strategy: BugLocatorStrategy;
  /** testid/id value, css selector, or `role:name` summary for role locators. */
  value: string;
  role?: string;
  name?: string;
  /** Human-readable target name for the step list. */
  label: string;
  tag: string;
}

export interface BugClickStep {
  type: 'click';
  at: number;
  url: string;
  locator: BugLocator;
}

export interface BugScrollStep {
  type: 'scroll';
  at: number;
  url: string;
  x: number;
  y: number;
  target: BugLocator | null;
}

export interface BugNavigateStep {
  type: 'navigate';
  at: number;
  url: string;
}

export type BugRecordedStep = BugClickStep | BugScrollStep | BugNavigateStep;

export interface BugRecorderSnapshot {
  /** `idle` (discarded), `recording`, `stopped` (steps kept for replay). */
  phase: 'idle' | 'recording' | 'stopped';
  tabId: string | null;
  startUrl: string;
  steps: BugRecordedStep[];
  startedAt: number | null;
  /** Why recording stopped, when it did not stop by user action. */
  stopReason: string | null;
}

export type BugAssertion =
  | { kind: 'text'; value: string }
  | { kind: 'urlPath'; value: string };

export interface BugReplayStepResult {
  index: number;
  type: BugRecordedStep['type'];
  label: string;
  ok: boolean;
  reason?: string;
  detail?: string;
}

export interface BugReplayAssertionResult {
  kind: BugAssertion['kind'];
  value: string;
  passed: boolean;
  actual: string;
  detail?: string;
}

export interface BugReplayResult {
  ok: boolean;
  startedAt: number;
  finishedAt: number;
  steps: BugReplayStepResult[];
  /** Null when no assertion was supplied. */
  assertion: BugReplayAssertionResult | null;
  finalUrl: string;
  beforeScreenshot: string | null;
  afterScreenshot: string | null;
  error?: string;
}

export type BugRecorderStartResult =
  | { ok: true; snapshot: BugRecorderSnapshot }
  | { ok: false; error: string };

export function isLocalAppUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1' ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

/** Route shown in UI/reports: URL without query parameters or hash. */
export function bugRouteOf(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

export function describeBugStep(step: BugRecordedStep): string {
  if (step.type === 'click') return `Click ${step.locator.label || step.locator.tag}`;
  if (step.type === 'scroll') return `Scroll to ${Math.round(step.x)}, ${Math.round(step.y)}`;
  return `Open ${bugRouteOf(step.url)}`;
}
