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

/** A saved test replay request sent to the Electron recorder on a chosen tab. */
export interface BugReplaySavedRequest {
  tabId: string;
  startUrl: string;
  steps: BugRecordedStep[];
  assertion?: BugAssertion | null;
}

function boundedString(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || Array.from(value).length > max) return null;
  return value;
}

function sanitizeLocator(raw: unknown): BugLocator | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const strategy = value.strategy;
  if (strategy !== 'testid' && strategy !== 'id' && strategy !== 'role' && strategy !== 'css') {
    return null;
  }
  const locatorValue = boundedString(value.value, 400);
  if (!locatorValue) return null;
  const label = boundedString(value.label, 300) ?? locatorValue;
  const tag = boundedString(value.tag, 80) ?? '';
  const role = value.role == null ? undefined : boundedString(value.role, 120);
  const name = value.name == null ? undefined : boundedString(value.name, 120);
  return {
    strategy,
    value: locatorValue,
    label,
    tag,
    ...(role ? { role } : {}),
    ...(name ? { name } : {}),
  };
}

/** Route-safe localhost URL for persistence: origin + path, no query or hash. */
export function sanitizeReplayRoute(raw: unknown): string | null {
  if (typeof raw !== 'string' || !isLocalAppUrl(raw)) return null;
  const route = bugRouteOf(raw);
  return isLocalAppUrl(route) ? route : null;
}

export function sanitizeBugAssertion(raw: unknown): BugAssertion | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.kind !== 'text' && value.kind !== 'urlPath') return null;
  if (typeof value.value !== 'string') return null;
  const text = value.value.trim();
  if (!text || Array.from(text).length > 1200) return null;
  return { kind: value.kind, value: text };
}

/**
 * Validate and bound recorded steps before saving or replaying them from disk.
 * Rejects non-local or cross-origin targets rather than guessing.
 */
export function sanitizeBugReplaySteps(rawStartUrl: unknown, rawSteps: unknown): {
  startUrl: string;
  steps: BugRecordedStep[];
} | null {
  const startUrl = sanitizeReplayRoute(rawStartUrl);
  if (!startUrl) return null;
  const origin = new URL(startUrl).origin;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;
  if (rawSteps.length > BUG_RECORDER_MAX_STEPS) return null;
  const steps: BugRecordedStep[] = [];
  for (const raw of rawSteps) {
    if (!raw || typeof raw !== 'object') return null;
    const item = raw as Record<string, unknown>;
    const at = typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : 0;
    if (item.type === 'navigate') {
      const url = sanitizeReplayRoute(item.url);
      if (!url || new URL(url).origin !== origin) return null;
      steps.push({ type: 'navigate', at, url });
      continue;
    }
    if (item.type === 'click') {
      const locator = sanitizeLocator(item.locator);
      const url = sanitizeReplayRoute(item.url);
      if (!locator || !url || new URL(url).origin !== origin) return null;
      steps.push({ type: 'click', at, url, locator });
      continue;
    }
    if (item.type === 'scroll') {
      if (typeof item.x !== 'number' || !Number.isFinite(item.x)) return null;
      if (typeof item.y !== 'number' || !Number.isFinite(item.y)) return null;
      const url = sanitizeReplayRoute(item.url);
      if (!url || new URL(url).origin !== origin) return null;
      const rawTarget = item.target;
      const target = rawTarget == null ? null : sanitizeLocator(rawTarget);
      if (rawTarget != null && !target) return null;
      steps.push({ type: 'scroll', at, url, x: item.x, y: item.y, target });
      continue;
    }
    return null;
  }
  return { startUrl, steps };
}

export function sanitizeBugReplaySavedRequest(raw: unknown): BugReplaySavedRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const tabId = boundedString(value.tabId, 160);
  if (!tabId) return null;
  const cleaned = sanitizeBugReplaySteps(value.startUrl, value.steps);
  if (!cleaned) return null;
  const assertion = value.assertion == null ? null : sanitizeBugAssertion(value.assertion);
  if (value.assertion != null && !assertion) return null;
  return { tabId, startUrl: cleaned.startUrl, steps: cleaned.steps, assertion };
}
