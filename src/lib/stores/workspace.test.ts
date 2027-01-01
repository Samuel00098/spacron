import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

import {
  __sanitisePersistedProjectState as sanitise,
  __remapPersistedArrangement as remapPersistedArrangement,
  __rebaseProjectPathValues as rebaseProjectPathValues,
  __setProjectIn as setProjectIn,
  moveProjectBetweenCollections,
  openWorkspace,
  recentWorkspaces,
  isProjectSwitching,
} from './workspace';
import type { Workspace } from '$lib/types/workspace';

/**
 * The per-project stage arrangement — Split's tiling and the primary room.
 *
 * These go through `sanitisePersistedProjectState` on the cold-start path, and a
 * field the sanitiser doesn't know about is dropped without a word even though
 * it was saved correctly. That is the trap `.spacron/memory/per-project-persistence.md`
 * warns about, and it is invisible until someone notices their layout isn't
 * coming back.
 */
describe('persisted stage arrangement', () => {
  it('restores each project right-sidebar tab and migrates legacy utility state', () => {
    expect(sanitise({ layout: { rightSidebarTab: 'search' } })?.layout?.rightSidebarTab).toBe('search');
    expect(sanitise({ layout: { rightSidebarTab: 'git' } })?.layout?.rightSidebarTab).toBe('review');
    expect(sanitise({ layout: { rightDrawerTool: 'review' } })?.layout?.rightSidebarTab).toBe('review');
    expect(sanitise({ layout: { rightSidebarTab: 'unknown' } })?.layout?.rightSidebarTab).toBe('files');
  });
  it('keeps whether the right sidebar was open and where Preview sat', () => {
    // Both were app-global, so a docked Preview and an open sidebar followed
    // you into projects that had neither.
    const kept = sanitise({ layout: { rightSidebarOpen: true, previewDocked: true } })?.layout;
    expect(kept?.rightSidebarOpen).toBe(true);
    expect(kept?.previewDocked).toBe(true);
    const legacy = sanitise({ layout: { previewVisible: true } })?.layout;
    expect(legacy?.rightSidebarOpen).toBe(false);
    expect(legacy?.previewDocked).toBe(true);
  });
  it('keeps the backend run that saved pane ids belong to', () => {
    // Without it every restore after a relaunch treats saved PTY ids as live and
    // re-attaches to whatever session now holds the same number.
    expect(sanitise({ ptyInstance: '1234-99' })?.ptyInstance).toBe('1234-99');
    expect(sanitise({})?.ptyInstance).toBeNull();
    expect(sanitise({ ptyInstance: 7 })?.ptyInstance).toBeNull();
  });
  it('keeps the task that owned each restored agent pane', () => {
    // Without it a re-attached agent on a remote box comes back unowned and its
    // task card resets to todo while the agent keeps working.
    const panes = sanitise({ terminalPanes: [
      { backendSessionId: 3, agentPreset: 'claude', ownerTaskId: 'task_abc-1', hasSession: true },
      { backendSessionId: 4, agentPreset: 'codex', ownerTaskId: '../../evil', hasSession: true },
    ] })?.terminalPanes;
    expect(panes?.[0].ownerTaskId).toBe('task_abc-1');
    expect(panes?.[1].ownerTaskId).toBeNull();
  });
  it('brings the tiling and the primary room back', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      ambient: 'gallery',
      splitSlots: ['terminal', 'agent:7', 'editor'],
      focusedRoom: 'agent:7',
      splitPresets: { 3: '3-left-master', 2: '2-rows' },
    });

    expect(state?.ambient).toBe('gallery');
    expect(state?.splitSlots).toEqual(['terminal', 'agent:7', 'editor']);
    expect(state?.focusedRoom).toBe('agent:7');
    expect(state?.splitPresets).toEqual({ 3: '3-left-master', 2: '2-rows' });
  });

  it('restores minimized rooms, switcher order, and the development terminal', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      minimizedRooms: ['editor', 'agent:12', '../bad', 42],
      roomOrder: ['preview', 'terminal', '../bad'],
      devTerminalOpen: true,
    });

    expect(state?.minimizedRooms).toEqual(['editor', 'agent:12']);
    expect(state?.roomOrder).toEqual(['preview', 'terminal']);
    expect(state?.devTerminalOpen).toBe(true);
  });

  it('filters invalid preset IDs and non-numeric keys from splitPresets', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      splitPresets: {
        3: '3-left-master',
        foo: 'invalid',
        2: 'danger_injection',
      },
    });

    expect(state?.splitPresets).toEqual({ 3: '3-left-master' });
  });

  it('keeps an empty arrangement empty — that is the "never arranged" sentinel', () => {
    // Not the same as "an empty stage": the shell derives its default two-pane
    // layout from it, so turning it into anything else changes what a project
    // that never touched the rail opens with.
    const state = sanitise({ openFiles: [], expandedPaths: [], splitSlots: [] });
    expect(state?.splitSlots).toEqual([]);
  });

  it('drops ids that are not room ids, keeping the rest of the arrangement', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      splitSlots: ['terminal', '../../etc/passwd', 'agent:notanumber', 42, null, 'editor'],
      focusedRoom: 'DROP TABLE rooms',
    });

    expect(state?.splitSlots).toEqual(['terminal', 'editor']);
    expect(state?.focusedRoom).toBeNull();
  });

  it('truncates a slot list longer than the stage can hold', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      splitSlots: Array.from({ length: 30 }, (_, i) => `agent:${i + 1}`),
    });

    expect(state?.splitSlots).toHaveLength(12);
    expect(state?.splitSlots?.[0]).toBe('agent:1');
  });

  it('reads state saved before the arrangement existed', () => {
    const state = sanitise({ openFiles: [], expandedPaths: [], ambient: 'focus' });

    expect(state?.splitSlots).toBeUndefined();
    expect(state?.focusedRoom).toBeNull();
  });
});

/**
 * The right utility drawer is per-project: a tool opened over one project must
 * not still be open over the next. It rides through persistence as a tool NAME,
 * so the sanitiser is the one thing standing between a hand-edited
 * `spacron_project_*` entry and an arbitrary string reaching the drawer.
 */
describe('persisted right drawer tool', () => {
  it('brings the open tool back', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      layout: { activeView: 'mobile', rightDrawerTool: 'mobile' },
    });

    expect(state?.layout?.rightDrawerTool).toBe('mobile');
  });

  it('treats a closed drawer as closed', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      layout: { activeView: 'terminal', rightDrawerTool: null },
    });

    expect(state?.layout?.rightDrawerTool).toBeNull();
  });

  it('closes the drawer for state saved before it was per-project', () => {
    // The whole point of the change: an absent field must mean "closed", never
    // "leave whatever the last project had open".
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      layout: { activeView: 'terminal' },
    });

    expect(state?.layout?.rightDrawerTool).toBeNull();
  });

  it('rejects a tool name this build does not have', () => {
    for (const bogus of ['definitely-not-a-tool', 'proto', 42, {}, ['mobile']]) {
      const state = sanitise({
        openFiles: [],
        expandedPaths: [],
        layout: { activeView: 'terminal', rightDrawerTool: bogus },
      });
      expect(state?.layout?.rightDrawerTool).toBeNull();
    }
  });
});

describe('persisted expandedRoom state', () => {
  it('preserves valid expanded room id', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      expandedRoom: 'terminal',
    });
    expect(state?.expandedRoom).toBe('terminal');
  });

  it('rejects invalid expanded room id', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      expandedRoom: 'malicious/../path',
    });
    expect(state?.expandedRoom).toBeNull();
  });
});


/**
 * The Terminal room is the one room whose open state is NOT a `LayoutState`
 * flag — it has its own store — so it has to be saved and sanitised by name or
 * closing it silently follows you into the next project.
 */
describe('persisted terminal room state', () => {
  const base = { openFiles: [], expandedPaths: [] };
  const layout = { activeView: 'terminal', editorSplitPreview: false };

  it('brings a closed terminal room back closed', () => {
    const state = sanitise({ ...base, layout: { ...layout, terminalRoomOpen: false } });
    expect(state?.layout?.terminalRoomOpen).toBe(false);
  });

  it('brings an open terminal room back open', () => {
    const state = sanitise({ ...base, layout: { ...layout, terminalRoomOpen: true } });
    expect(state?.layout?.terminalRoomOpen).toBe(true);
  });

  it('treats state saved before the field existed as open', () => {
    const state = sanitise({ ...base, layout });
    expect(state?.layout?.terminalRoomOpen).toBe(true);
  });
});

/**
 * The editor's own flag round-trips through the sanitiser. Its close used to be
 * undone later, by the unconditional default stage at the end of
 * `restoreProjectState` — the persisted `false` arrived intact and was then
 * overwritten, which is why this assertion alone never caught the bug.
 */
describe('persisted editor room state', () => {
  it('brings a closed editor back closed', () => {
    const state = sanitise({
      openFiles: [],
      expandedPaths: [],
      layout: { activeView: 'terminal', editorSplitPreview: false, editorVisible: false },
    });
    expect(state?.layout?.editorVisible).toBe(false);
  });
});

/**
 * Dragging a project onto another collection, and picking one out of the move
 * menu, both land here. The index arithmetic is the part that goes wrong: a drop
 * inside one collection has to remove before it inserts, or the position the
 * drop was aimed at has already shifted by one.
 */
describe('moving a project between collections', () => {
  function collection(id: string, paths: string[], active: string | null = null): Workspace {
    return {
      id,
      name: id,
      project_paths: paths,
      active_project_path: active,
      last_opened: '0',
    };
  }

  it('appends to the target when no sibling is named', () => {
    const next = moveProjectBetweenCollections(
      [collection('a', ['/one', '/two']), collection('b', ['/three'])],
      '/one',
      'a',
      'b',
    );

    expect(next[0].project_paths).toEqual(['/two']);
    expect(next[1].project_paths).toEqual(['/three', '/one']);
  });

  it('lands the project before the card it was dropped on', () => {
    const next = moveProjectBetweenCollections(
      [collection('a', ['/one']), collection('b', ['/two', '/three'])],
      '/one',
      'a',
      'b',
      '/three',
    );

    expect(next[1].project_paths).toEqual(['/two', '/one', '/three']);
  });

  it('reorders within one collection without the removal shifting the target', () => {
    // Dropping the first card before the last: remove-then-insert on one list.
    // Splicing into the original list instead puts it one slot too far left.
    const next = moveProjectBetweenCollections(
      [collection('a', ['/one', '/two', '/three'])],
      '/one',
      'a',
      'a',
      '/three',
    );

    expect(next[0].project_paths).toEqual(['/two', '/one', '/three']);
  });

  it('sends a project to the end of its own collection', () => {
    const next = moveProjectBetweenCollections(
      [collection('a', ['/one', '/two', '/three'])],
      '/one',
      'a',
      'a',
    );

    expect(next[0].project_paths).toEqual(['/two', '/three', '/one']);
  });

  it('never duplicates a project the target already holds', () => {
    const next = moveProjectBetweenCollections(
      [collection('a', ['/one']), collection('b', ['/one', '/two'])],
      '/one',
      'a',
      'b',
      '/two',
    );

    expect(next[1].project_paths).toEqual(['/one', '/two']);
  });

  it('repoints a source collection that was pointing at the project it lost', () => {
    const next = moveProjectBetweenCollections(
      [collection('a', ['/one', '/two'], '/one'), collection('b', [])],
      '/one',
      'a',
      'b',
    );

    expect(next[0].active_project_path).toBe('/two');
  });

  it('clears the source pointer when the collection is left empty', () => {
    const next = moveProjectBetweenCollections(
      [collection('a', ['/one'], '/one'), collection('b', [])],
      '/one',
      'a',
      'b',
    );

    expect(next[0].project_paths).toEqual([]);
    expect(next[0].active_project_path).toBeNull();
  });

  it('leaves collections that are neither source nor target alone', () => {
    const untouched = collection('c', ['/four'], '/four');
    const next = moveProjectBetweenCollections(
      [collection('a', ['/one']), collection('b', []), untouched],
      '/one',
      'a',
      'b',
    );

    expect(next[2]).toBe(untouched);
  });
});

/**
 * The `projects` Map is zustand-backed, so React consumers compare it by
 * reference. Writing it in place (`p.set(id, project); return p`) left the
 * identity unchanged, so `useWorkspaceStore((s) => s.projects)` never
 * re-rendered and anything memoised on it stayed frozen at the empty Map the
 * panel mounted with — which is what made the Projects panel report "Nothing
 * open in this project" for every project, rooms and running sessions alike.
 */
describe('projects map writes', () => {
  const project = (id: string) => ({ id, name: id, root_path: `/repos/${id}` }) as never;

  it('returns a new Map so memoised consumers recompute', () => {
    const before = new Map<string, never>();
    const after = setProjectIn(before, 'p1', project('p1'));

    expect(after).not.toBe(before);
    expect(after.get('p1')).toBeDefined();
  });

  it('leaves the previous Map untouched', () => {
    const before = new Map<string, never>();
    setProjectIn(before, 'p1', project('p1'));

    expect(before.size).toBe(0);
  });

  it('carries existing projects forward and replaces one in place by id', () => {
    const first = setProjectIn(new Map<string, never>(), 'p1', project('p1'));
    const second = setProjectIn(first, 'p2', project('p2'));
    const replaced = setProjectIn(second, 'p1', project('p1'));

    expect([...second.keys()]).toEqual(['p1', 'p2']);
    expect(replaced).not.toBe(second);
    expect([...replaced.keys()]).toEqual(['p1', 'p2']);
    expect(replaced.get('p1')).not.toBe(second.get('p1'));
  });
});

describe('project root rename path migration', () => {
  it('rebases nested persisted paths without touching unrelated paths', () => {
    const oldRoot = 'C:\\work\\before';
    const newRoot = 'C:\\work\\after';
    const migrated = rebaseProjectPathValues({
      activeFile: 'C:\\work\\before\\src\\main.ts',
      expandedPaths: new Set(['C:\\work\\before\\src']),
      cache: new Map([['C:\\work\\before\\README.md', { path: 'D:\\other\\file.ts' }]]),
    }, oldRoot, newRoot) as {
      activeFile: string;
      expandedPaths: Set<string>;
      cache: Map<string, { path: string }>;
    };

    expect(migrated.activeFile).toBe('C:\\work\\after\\src\\main.ts');
    expect([...migrated.expandedPaths]).toEqual(['C:\\work\\after\\src']);
    expect([...migrated.cache.keys()]).toEqual(['C:\\work\\after\\README.md']);
    expect([...migrated.cache.values()][0]?.path).toBe('D:\\other\\file.ts');
  });
});

/**
 * Opening a workspace clears every store and then re-opens its projects one
 * backend round-trip at a time. The shell veils the stage only while
 * `isProjectSwitching` is set, so it has to go up before that half-built stage
 * and come back down even when no project restore takes over.
 */
describe('openWorkspace switching flag', () => {
  it('holds the flag while projects load and drops it when nothing restores', async () => {
    let fail!: (err: Error) => void;
    const pending = new Promise<never>((_, reject) => { fail = reject; });
    const invoke = vi.fn(() => pending);
    vi.doMock('@tauri-apps/api/core', () => ({ invoke }));

    recentWorkspaces.set([
      { id: 'ws-veil', name: 'ws', project_paths: ['/missing'], active_project_path: '/missing', last_opened: '0' },
    ]);
    const opening = openWorkspace('ws-veil');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(get(isProjectSwitching)).toBe(true);

    fail(new Error('gone'));
    await opening;
    expect(get(isProjectSwitching)).toBe(false);
    vi.doUnmock('@tauri-apps/api/core');
  });
});

describe('shared browser', () => {
  it('preserves the same pages and selected URL through cold and cached project switches', async () => {
    const { restoreProjectState, saveProjectState } = await import('./workspace');
    const browser = await import('./preview');
    try {
      await restoreProjectState('browser-a', 'C:/browser-a');
      const first = browser.createPreviewBrowserTab('https://example.org/first');
      saveProjectState('browser-a');
      await restoreProjectState('browser-b', 'C:/browser-b');
      expect(get(browser.activePreviewTabId)).toBe(first);
      const second = browser.createPreviewBrowserTab('https://example.org/second');
      browser.commitInternalNavigation('https://example.org/detail');
      const pages = get(browser.previewTabs);
      saveProjectState('browser-b');
      await restoreProjectState('browser-a', 'C:/browser-a');
      expect(get(browser.previewTabs)).toBe(pages);
      expect(get(browser.activePreviewTabId)).toBe(second);
      expect(get(browser.currentUrl)).toBe('https://example.org/detail');
      browser.closePreviewBrowserTab(first);
      await restoreProjectState('browser-b', 'C:/browser-b');
      expect(get(browser.previewTabs).some(tab => tab.id === first)).toBe(false);
    } finally {
      browser.resetPreviewTabsState();
    }
  });
});

describe('right sidebar width', () => {
  it('stays put when a project never opened before is restored', async () => {
    const { restoreProjectState } = await import('./workspace');
    const { useLayoutStore } = await import('./zustand/layout');
    useLayoutStore.setState({ rightDrawerWidth: 512, previewDrawerWidth: 777, sidebarWidth: 200 });
    await restoreProjectState('never-opened', 'C:/never-opened');
    expect(useLayoutStore.getState()).toMatchObject({ rightDrawerWidth: 512, previewDrawerWidth: 777, sidebarWidth: 310 });
  });
});

describe('remapping persisted agent rooms on cold restart', () => {
  it('remaps expanded, focused, and split agent rooms to newly restored session ids', () => {
    const remapped = remapPersistedArrangement(
      {
        expandedRoom: 'agent-7',
        focusedRoom: 'agent-7',
        splitSlots: ['agent-7', 'editor', 'agent-9'],
        minimizedRooms: ['agent-9'],
        roomOrder: ['editor', 'agent-7', 'agent-9'],
      },
      new Map([['agent-7', 'agent-1']]),
      ['agent-1', 'agent-2'],
    );
    expect(remapped.expandedRoom).toBe('agent-1');
    expect(remapped.focusedRoom).toBe('agent-1');
    expect(remapped.splitSlots).toEqual(['agent-1', 'editor', 'agent-2']);
    expect(remapped.minimizedRooms).toEqual(['agent-2']);
    expect(remapped.roomOrder).toEqual(['editor', 'agent-1', 'agent-2']);
  });

  it('keeps non-agent rooms untouched and drops stale agent ids when none restored', () => {
    const remapped = remapPersistedArrangement(
      {
        expandedRoom: 'editor',
        focusedRoom: 'editor',
        splitSlots: ['editor', 'agent-4'],
        minimizedRooms: [],
        roomOrder: ['editor', 'agent-4'],
      },
      new Map(),
      [],
    );
    expect(remapped.expandedRoom).toBe('editor');
    expect(remapped.focusedRoom).toBe('editor');
    expect(remapped.splitSlots).toEqual(['editor']);
    expect(remapped.roomOrder).toEqual(['editor']);
  });
});
