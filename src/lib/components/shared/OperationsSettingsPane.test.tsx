// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Project } from '$lib/types/workspace';

const state = vi.hoisted(() => {
  function makeStore<T>(initial: T) {
    let val = initial;
    const subs = new Set<(v: T) => void>();
    return {
      subscribe(fn: (v: T) => void) {
        fn(val);
        subs.add(fn);
        return () => { subs.delete(fn); };
      },
      set(next: T) {
        val = next;
        for (const fn of subs) fn(val);
      },
    };
  }
  const projA: Project = {
    id: 'proj-a',
    name: 'New folder',
    root_path: 'C:\\Users\\test\\Downloads\\New folder',
    state: { open_files: [], active_file: null, last_modified: '' },
  };
  const projB: Project = {
    id: 'proj-b',
    name: 'Video Gen',
    root_path: 'C:\\Users\\test\\Works\\Video Gen',
    state: { open_files: [], active_file: null, last_modified: '' },
  };
  return {
    makeStore,
    projA,
    projB,
    activeProject: makeStore<Project | null>(projA),
    activeProjectId: makeStore<string | null>(projA.id),
    projects: makeStore<Map<string, Project>>(new Map([[projA.id, projA], [projB.id, projB]])),
    loadTimeMachine: vi.fn(async () => {}),
    loadProjectMap: vi.fn(async () => null),
    loadSavedTests: vi.fn(async () => {}),
    loadArena: vi.fn(async () => {}),
  };
});

vi.mock('$lib/stores/workspace', () => ({
  activeProject: state.activeProject,
  activeProjectId: state.activeProjectId,
  projects: state.projects,
}));
vi.mock('$lib/stores/projectSettings', () => ({
  allProjectSettings: state.makeStore({}),
  projectConfigFor: () => ({}),
}));
vi.mock('$lib/stores/projectWorktrees', () => ({
  workingRootFor: (_id: string, root: string | null) => root,
}));
vi.mock('$lib/stores/timeMachine', () => ({
  timeMachineState: state.makeStore({ projectId: null, snapshots: [], loading: false, busy: false, error: null }),
  captureTimeMachineSnapshot: vi.fn(),
  deleteTimeMachineSnapshot: vi.fn(),
  loadTimeMachine: state.loadTimeMachine,
  previewTimeMachineRestore: vi.fn(),
  restoreTimeMachineSnapshot: vi.fn(),
}));
vi.mock('$lib/stores/projectMap', () => ({
  projectMapState: state.makeStore({ projectId: null, rootPath: '', map: null, explanation: null, loading: false, building: false, error: null }),
  buildProjectMapNow: vi.fn(),
  clearProjectMapExplanation: vi.fn(),
  explainProjectMapNow: vi.fn(),
  loadProjectMap: state.loadProjectMap,
}));
vi.mock('$lib/stores/savedTests', () => ({
  savedTests: state.makeStore({}),
  savedTestRunState: state.makeStore({ projectId: null, testId: null, running: false, result: null }),
  loadSavedTests: state.loadSavedTests,
  saveTestFromRecording: vi.fn(),
  deleteSavedTest: vi.fn(),
  replaySavedTest: vi.fn(),
}));
vi.mock('$lib/stores/bugRecorder', () => ({
  bugRecorderState: state.makeStore({ snapshot: null, assertionKind: 'text', assertionValue: '' }),
}));
vi.mock('$lib/stores/preview', () => ({
  activePreviewTabId: state.makeStore(null),
}));
vi.mock('$lib/stores/agentArena', () => ({
  arenaState: state.makeStore({ projectId: null, runs: [], loading: false, launching: false, error: null }),
  deleteArenaRun: vi.fn(),
  loadArena: state.loadArena,
}));

import OperationsSettingsPane from './OperationsSettingsPane';

describe('OperationsSettingsPane', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.activeProject.set(state.projA);
    state.activeProjectId.set(state.projA.id);
  });

  it('allows switching between projects inside Operations and reloads project data', async () => {
    render(<OperationsSettingsPane projects={[state.projA, state.projB]} />);

    expect(screen.getByText(state.projA.root_path)).toBeTruthy();
    await waitFor(() => {
      expect(state.loadTimeMachine).toHaveBeenCalledWith(state.projA.id, state.projA.root_path);
      expect(state.loadProjectMap).toHaveBeenCalledWith(state.projA.id, state.projA.root_path);
      expect(state.loadSavedTests).toHaveBeenCalledWith(state.projA.id, state.projA.root_path);
      expect(state.loadArena).toHaveBeenCalledWith(state.projA.id, state.projA.root_path);
    });

    fireEvent.click(screen.getByLabelText('Switch project'));
    fireEvent.click(await screen.findByRole('option', { name: /Video Gen/ }));

    expect(screen.getByText(state.projB.root_path)).toBeTruthy();
    await waitFor(() => {
      expect(state.loadTimeMachine).toHaveBeenCalledWith(state.projB.id, state.projB.root_path);
      expect(state.loadProjectMap).toHaveBeenCalledWith(state.projB.id, state.projB.root_path);
      expect(state.loadSavedTests).toHaveBeenCalledWith(state.projB.id, state.projB.root_path);
      expect(state.loadArena).toHaveBeenCalledWith(state.projB.id, state.projB.root_path);
    });
  });
});
