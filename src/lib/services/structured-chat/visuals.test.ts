import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import { sessionVisualsStore } from '$lib/stores/sessionVisuals';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('$lib/react/useStore', () => ({ useStore: (s: { subscribe: (fn: (v: unknown) => void) => () => void }) => get(s as never) }));

import {
  __resetStructuredVisualsForTests,
  bindStructuredVisualsKey,
  copyVisualsFolder,
  deleteVisualsFolder,
  hydrateStructuredVisuals,
  prepareStructuredVisuals,
  structuredVisualsSpot,
} from './visuals';

describe('structured chat visuals persistence', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    __resetStructuredVisualsForTests();
    invokeMock.mockImplementation(async (cmd: string, args: Record<string, string>) => {
      if (cmd === 'chat_visuals_prepare') {
        return {
          key: args.key,
          dir: `/data/spacron/chat-visuals/${args.key}`,
          baseUrl: `http://127.0.0.1:41234/v/sec/${args.key}/`,
        };
      }
      return undefined;
    });
  });

  it('uses the pane’s bound persistent key and updates the reactive store', async () => {
    bindStructuredVisualsKey(10, 'saved-chat-key');
    const env = await prepareStructuredVisuals(10);
    expect(invokeMock).toHaveBeenCalledWith('chat_visuals_prepare', { key: 'saved-chat-key' });
    expect(env).toEqual({ SPACRON_CHAT_VISUALS_DIR: '/data/spacron/chat-visuals/saved-chat-key' });
    expect(structuredVisualsSpot(10)?.key).toBe('saved-chat-key');
    expect(get(sessionVisualsStore)[10]?.dir).toBe('/data/spacron/chat-visuals/saved-chat-key');
  });

  it('switches to the new chat’s folder when a pane rebinds to a different record', async () => {
    bindStructuredVisualsKey(11, 'chat-one');
    await prepareStructuredVisuals(11);
    expect(structuredVisualsSpot(11)?.key).toBe('chat-one');

    bindStructuredVisualsKey(11, 'chat-two');
    const env = await prepareStructuredVisuals(11);
    expect(env).toEqual({ SPACRON_CHAT_VISUALS_DIR: '/data/spacron/chat-visuals/chat-two' });
    expect(structuredVisualsSpot(11)?.key).toBe('chat-two');
  });

  it('dedupes concurrent hydration and startup calls for the same pane and key', async () => {
    const [spot, env] = await Promise.all([
      hydrateStructuredVisuals(12, 'shared-key'),
      prepareStructuredVisuals(12),
    ]);
    expect(spot?.key).toBe('shared-key');
    expect(env).toEqual({ SPACRON_CHAT_VISUALS_DIR: '/data/spacron/chat-visuals/shared-key' });
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('copies and deletes visuals folders via backend RPCs', async () => {
    await copyVisualsFolder('parent-key', 'fork-key');
    expect(invokeMock).toHaveBeenCalledWith('chat_visuals_copy', { fromKey: 'parent-key', toKey: 'fork-key' });

    await copyVisualsFolder('same-key', 'same-key');
    expect(invokeMock).toHaveBeenCalledTimes(1);

    await deleteVisualsFolder('fork-key');
    expect(invokeMock).toHaveBeenCalledWith('chat_visuals_delete', { key: 'fork-key' });
  });
});
