import { beforeEach, describe, expect, it, vi } from 'vitest';

const projectState = vi.hoisted(() => ({
  read: vi.fn(async (_projectId: string, _root: string | null, _key: string): Promise<string | null> => null),
  write: vi.fn(async (_projectId: string, _key: string, _value: string): Promise<void> => {}),
}));
const replaySaved = vi.hoisted(() => vi.fn());

vi.mock('$lib/services/project-state', () => ({
  readProjectState: projectState.read,
  writeProjectState: projectState.write,
}));
vi.mock('$lib/platform/bridge', () => ({
  getElectronBridge: () => ({ browser: { bugRecorder: { replaySaved } } }),
}));

import {
  __resetSavedTestsForTests,
  loadSavedTests,
  parseSavedTests,
  replaySavedTest,
  saveSavedTest,
  savedTestOutline,
  savedTests,
} from './savedTests';
import { get } from '$lib/stores/storeCompat';

beforeEach(() => {
  projectState.read.mockReset();
  projectState.read.mockResolvedValue(null);
  projectState.write.mockReset();
  replaySaved.mockReset();
  __resetSavedTestsForTests();
});

describe('saved tests', () => {
  it('sanitises persisted tests and drops cross-origin or malformed steps', () => {
    const raw = JSON.stringify([
      {
        id: 'ok',
        name: 'Checkout',
        createdAt: 1,
        updatedAt: 2,
        startUrl: 'http://localhost:5173/cart?secret=1#x',
        steps: [
          { type: 'navigate', at: 0, url: 'http://localhost:5173/cart' },
          { type: 'click', at: 1, url: 'http://localhost:5173/cart', locator: { strategy: 'testid', value: 'buy' } },
        ],
        assertion: { kind: 'text', value: 'Thanks' },
      },
      {
        id: 'evil',
        name: 'Elsewhere',
        startUrl: 'https://example.com/',
        steps: [{ type: 'navigate', at: 0, url: 'https://example.com/' }],
      },
      {
        id: 'cross',
        name: 'Cross origin',
        startUrl: 'http://localhost:5173/',
        steps: [{ type: 'navigate', at: 0, url: 'http://localhost:9999/' }],
      },
    ]);
    const tests = parseSavedTests(raw);
    expect(tests).toHaveLength(1);
    expect(tests[0].id).toBe('ok');
    expect(tests[0].startUrl).toBe('http://localhost:5173/cart');
    expect(tests[0].assertion).toEqual({ kind: 'text', value: 'Thanks' });
    expect(savedTestOutline(tests[0])).toEqual(['1. Open http://localhost:5173/cart', '2. Click buy']);
  });

  it('saves a local test and persists it app-privately', async () => {
    const test = await saveSavedTest('p1', '/repo', {
      name: 'Login',
      startUrl: 'http://localhost:5173/login?next=/',
      steps: [{ type: 'navigate', at: 0, url: 'http://localhost:5173/login' }],
      assertion: null,
    });
    expect(test).not.toBeNull();
    expect(test!.startUrl).toBe('http://localhost:5173/login');
    expect(get(savedTests).p1).toHaveLength(1);
    expect(projectState.write).toHaveBeenCalledWith(
      'p1',
      'saved-tests.json',
      expect.stringContaining('"name":"Login"'),
    );
  });

  it('refuses to save a non-localhost recording', async () => {
    const test = await saveSavedTest('p1', '/repo', {
      name: 'Remote',
      startUrl: 'https://example.com/',
      steps: [{ type: 'navigate', at: 0, url: 'https://example.com/' }],
    });
    expect(test).toBeNull();
    expect(projectState.write).not.toHaveBeenCalled();
  });

  it('replays a saved test only on an explicit call and records the result', async () => {
    projectState.read.mockResolvedValue(
      JSON.stringify([
        {
          id: 't1',
          name: 'Login',
          createdAt: 1,
          updatedAt: 1,
          startUrl: 'http://localhost:5173/login',
          steps: [{ type: 'navigate', at: 0, url: 'http://localhost:5173/login' }],
          assertion: { kind: 'urlPath', value: '/dashboard' },
        },
      ]),
    );
    replaySaved.mockResolvedValue({
      ok: true,
      startedAt: 1,
      finishedAt: 2,
      steps: [{ index: 0, type: 'navigate', label: 'Open', ok: true }],
      assertion: null,
      finalUrl: 'http://localhost:5173/dashboard',
      beforeScreenshot: null,
      afterScreenshot: null,
    });
    await loadSavedTests('p1', '/repo');
    const missingTab = await replaySavedTest('p1', '/repo', 't1', '');
    expect(missingTab.ok).toBe(false);
    expect(replaySaved).not.toHaveBeenCalled();

    const result = await replaySavedTest('p1', '/repo', 't1', 'tab-1');
    expect(result.ok).toBe(true);
    expect(replaySaved).toHaveBeenCalledWith({
      tabId: 'tab-1',
      startUrl: 'http://localhost:5173/login',
      steps: [{ type: 'navigate', at: 0, url: 'http://localhost:5173/login' }],
      assertion: { kind: 'urlPath', value: '/dashboard' },
    });
    expect(get(savedTests).p1[0].lastRun?.ok).toBe(true);
  });

  it('returns a clear error when the desktop bridge is absent', async () => {
    const result = await replaySavedTest('p1', '/repo', 'missing', 'tab-1');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Saved test not found.');
  });
});
