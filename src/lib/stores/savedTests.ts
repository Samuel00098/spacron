/**
 * Saved local tests + on-demand replay.
 *
 * Saved tests are sanitised recordings (localhost origin + path only, no query
 * strings, bounded steps) stored in app-private `saved-tests.json`. Replaying a
 * saved test is a local Electron DOM replay: zero model calls. Only an
 * explicitly pressed "Replay" button starts one.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { getElectronBridge } from '$lib/platform/bridge';
import {
  BUG_RECORDER_MAX_STEPS,
  describeBugStep,
  sanitizeBugAssertion,
  sanitizeBugReplaySteps,
  type BugAssertion,
  type BugRecordedStep,
  type BugRecorderSnapshot,
  type BugReplayResult,
} from '$lib/services/bugRecorderTypes';
import { readProjectState, writeProjectState } from '$lib/services/project-state';

export const SAVED_TESTS_KEY = 'saved-tests.json';
export const SAVED_TESTS_MAX = 50;

export interface SavedTestLastRun {
  at: number;
  ok: boolean;
  error?: string;
}

export interface SavedTest {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  startUrl: string;
  steps: BugRecordedStep[];
  assertion: BugAssertion | null;
  lastRun: SavedTestLastRun | null;
}

export interface SavedTestRunState {
  projectId: string;
  testId: string;
  running: boolean;
  result: BugReplayResult | null;
  error: string | null;
}

export const savedTests = writable<Record<string, SavedTest[]>>({});
export const savedTestRunState = writable<SavedTestRunState>({
  projectId: '',
  testId: '',
  running: false,
  result: null,
  error: null,
});

const loaded = new Set<string>();

export function __resetSavedTestsForTests(): void {
  loaded.clear();
  savedTests.set({});
  savedTestRunState.set({ projectId: '', testId: '', running: false, result: null, error: null });
}

function sanitizeSavedTest(raw: unknown): SavedTest | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || !value.id.trim()) return null;
  if (typeof value.name !== 'string' || !value.name.trim()) return null;
  const cleaned = sanitizeBugReplaySteps(value.startUrl, value.steps);
  if (!cleaned) return null;
  const assertion = value.assertion == null ? null : sanitizeBugAssertion(value.assertion);
  if (value.assertion != null && !assertion) return null;
  const lastRunRaw = value.lastRun;
  let lastRun: SavedTestLastRun | null = null;
  if (lastRunRaw && typeof lastRunRaw === 'object') {
    const lr = lastRunRaw as Record<string, unknown>;
    if (typeof lr.at === 'number' && typeof lr.ok === 'boolean') {
      lastRun = {
        at: lr.at,
        ok: lr.ok,
        ...(typeof lr.error === 'string' && lr.error ? { error: lr.error } : {}),
      };
    }
  }
  return {
    id: value.id.trim().slice(0, 80),
    name: value.name.trim().slice(0, 120),
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
    startUrl: cleaned.startUrl,
    steps: cleaned.steps,
    assertion,
    lastRun,
  };
}

export function parseSavedTests(raw: string | null): SavedTest[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const tests: SavedTest[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const test = sanitizeSavedTest(item);
      if (!test || seen.has(test.id)) continue;
      seen.add(test.id);
      tests.push(test);
    }
    return tests
      .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))
      .slice(0, SAVED_TESTS_MAX);
  } catch {
    return [];
  }
}

export function localSavedTestsFor(projectId: string): SavedTest[] {
  return get(savedTests)[projectId] ?? [];
}

export async function loadSavedTests(
  projectId: string,
  rootPath?: string | null,
  force = false,
): Promise<SavedTest[]> {
  if (!projectId) return [];
  if (loaded.has(projectId) && !force) return localSavedTestsFor(projectId);
  let raw: string | null = null;
  try {
    raw = await readProjectState(projectId, rootPath ?? null, SAVED_TESTS_KEY);
  } catch {
    raw = null;
  }
  const tests = parseSavedTests(raw);
  loaded.add(projectId);
  savedTests.update((all) => ({ ...all, [projectId]: tests }));
  return tests;
}

async function persist(projectId: string, tests: SavedTest[]): Promise<void> {
  const bounded = tests.slice(0, SAVED_TESTS_MAX);
  savedTests.update((all) => ({ ...all, [projectId]: bounded }));
  try {
    await writeProjectState(projectId, SAVED_TESTS_KEY, JSON.stringify(bounded));
  } catch (err) {
    console.error('Failed to save tests:', err);
  }
}

export interface SaveTestInput {
  name: string;
  startUrl: string;
  steps: BugRecordedStep[];
  assertion?: BugAssertion | null;
}

/** Save a sanitised test from explicit recording data. */
export async function saveSavedTest(
  projectId: string,
  rootPath: string | null | undefined,
  input: SaveTestInput,
): Promise<SavedTest | null> {
  if (!projectId) return null;
  if (!loaded.has(projectId)) await loadSavedTests(projectId, rootPath);
  const cleaned = sanitizeBugReplaySteps(input.startUrl, input.steps);
  const name = input.name.trim().slice(0, 120);
  if (!cleaned || !name) return null;
  const assertion = input.assertion == null ? null : sanitizeBugAssertion(input.assertion);
  if (input.assertion != null && !assertion) return null;
  const now = Date.now();
  const test: SavedTest = {
    id: `test-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    createdAt: now,
    updatedAt: now,
    startUrl: cleaned.startUrl,
    steps: cleaned.steps,
    assertion,
    lastRun: null,
  };
  await persist(projectId, [test, ...localSavedTestsFor(projectId)]);
  return test;
}

/**
 * Save the currently stopped recording as a reusable saved test. Explicit
 * button action only; stores the recording's localhost route and steps.
 */
export async function saveTestFromRecording(
  projectId: string,
  rootPath: string | null | undefined,
  name: string,
  snapshot: BugRecorderSnapshot | null,
  assertion?: BugAssertion | null,
): Promise<{ test: SavedTest | null; error?: string }> {
  if (!snapshot || snapshot.phase !== 'stopped' || snapshot.steps.length === 0) {
    return { test: null, error: 'Stop a recording first to save it as a test.' };
  }
  if (snapshot.steps.length > BUG_RECORDER_MAX_STEPS) {
    return { test: null, error: `A saved test can hold at most ${BUG_RECORDER_MAX_STEPS} steps.` };
  }
  const test = await saveSavedTest(projectId, rootPath, {
    name,
    startUrl: snapshot.startUrl,
    steps: snapshot.steps,
    assertion: assertion ?? null,
  });
  return test ? { test } : { test: null, error: 'The recording could not be saved as a valid local test.' };
}

export async function deleteSavedTest(
  projectId: string,
  testId: string,
  rootPath?: string | null,
): Promise<void> {
  if (!projectId || !testId) return;
  if (!loaded.has(projectId)) await loadSavedTests(projectId, rootPath);
  await persist(
    projectId,
    localSavedTestsFor(projectId).filter((test) => test.id !== testId),
  );
}

/**
 * Replay one saved test on the given preview tab. Local DOM replay only; the
 * caller must have chosen the test and tab explicitly (a button press).
 */
export async function replaySavedTest(
  projectId: string,
  rootPath: string | null | undefined,
  testId: string,
  tabId: string,
  opts: { assertion?: BugAssertion | null; timeoutMs?: number } = {},
): Promise<{ ok: boolean; result: BugReplayResult | null; error?: string }> {
  if (!loaded.has(projectId)) await loadSavedTests(projectId, rootPath);
  const test = localSavedTestsFor(projectId).find((item) => item.id === testId);
  if (!test) return { ok: false, result: null, error: 'Saved test not found.' };
  if (!tabId) return { ok: false, result: null, error: 'Open a localhost preview tab before replaying.' };
  const bridge = getElectronBridge();
  if (!bridge || typeof bridge.browser.bugRecorder.replaySaved !== 'function') {
    return { ok: false, result: null, error: 'Saved test replay is available in the desktop app.' };
  }
  const cleaned = sanitizeBugReplaySteps(test.startUrl, test.steps);
  if (!cleaned) return { ok: false, result: null, error: 'Saved test data is invalid.' };
  const assertion = opts.assertion === undefined ? test.assertion : opts.assertion;
  savedTestRunState.set({ projectId, testId, running: true, result: null, error: null });
  try {
    const result = await bridge.browser.bugRecorder.replaySaved({
      tabId,
      startUrl: cleaned.startUrl,
      steps: cleaned.steps,
      assertion: assertion ?? null,
    });
    const now = Date.now();
    const updated: SavedTest = {
      ...test,
      updatedAt: now,
      lastRun: { at: now, ok: result.ok, ...(result.error ? { error: result.error } : {}) },
    };
    const next = localSavedTestsFor(projectId).map((item) => (item.id === testId ? updated : item));
    savedTestRunState.set({ projectId, testId, running: false, result, error: result.error ?? null });
    await persist(projectId, next);
    return { ok: result.ok, result };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    savedTestRunState.set({ projectId, testId, running: false, result: null, error });
    return { ok: false, result: null, error };
  }
}

/** Human-readable step outline used in the saved tests list. */
export function savedTestOutline(test: SavedTest): string[] {
  return test.steps.map((step, index) => `${index + 1}. ${describeBugStep(step)}`);
}
