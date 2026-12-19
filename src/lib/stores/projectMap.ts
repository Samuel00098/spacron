/**
 * Reactive store for the local incremental project map. Indexing and the
 * on-request explanation are local only; no model calls are made.
 */
import { get, writable } from '$lib/stores/storeCompat';
import { readProjectState, writeProjectState } from '$lib/services/project-state';
import {
  PROJECT_MAP_KEY,
  buildProjectMap,
  explainProjectMap,
  parseProjectMap,
  type ProjectMapIndex,
} from '$lib/services/project-map';

export interface ProjectMapState {
  projectId: string;
  rootPath: string;
  map: ProjectMapIndex | null;
  loading: boolean;
  building: boolean;
  error: string | null;
  /** Generated only after the user explicitly asks for an explanation. */
  explanation: string | null;
}

const EMPTY: ProjectMapState = {
  projectId: '',
  rootPath: '',
  map: null,
  loading: false,
  building: false,
  error: null,
  explanation: null,
};

export const projectMapState = writable<ProjectMapState>(EMPTY);

const loadedProjects = new Set<string>();

export function __resetProjectMapStoreForTests(): void {
  loadedProjects.clear();
  projectMapState.set(EMPTY);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function loadProjectMap(
  projectId: string,
  rootPath?: string | null,
  force = false,
): Promise<ProjectMapIndex | null> {
  if (!projectId) return null;
  const root = rootPath ?? '';
  if (!force && loadedProjects.has(projectId) && get(projectMapState).projectId === projectId) {
    return get(projectMapState).map;
  }
  projectMapState.update((state) => ({
    ...state,
    projectId,
    rootPath: root,
    loading: true,
    error: null,
    ...(state.projectId === projectId ? {} : { map: null, explanation: null }),
  }));
  try {
    const raw = await readProjectState(projectId, root || null, PROJECT_MAP_KEY);
    const map = parseProjectMap(raw);
    loadedProjects.add(projectId);
    projectMapState.update((state) =>
      state.projectId === projectId ? { ...state, map, loading: false } : state,
    );
    return map;
  } catch (err) {
    projectMapState.update((state) => ({
      ...state,
      loading: false,
      error: errorText(err),
    }));
    return null;
  }
}

/**
 * Build (or incrementally refresh) the index for the project and persist it.
 * Unchanged files are reused from the previously saved index.
 */
export async function buildProjectMapNow(
  projectId: string,
  rootPath: string,
): Promise<ProjectMapIndex | null> {
  if (!projectId || !rootPath) return null;
  projectMapState.update((state) => ({
    ...state,
    projectId,
    rootPath,
    building: true,
    error: null,
  }));
  try {
    let previous = get(projectMapState).projectId === projectId ? get(projectMapState).map : null;
    if (!previous) {
      const raw = await readProjectState(projectId, rootPath, PROJECT_MAP_KEY);
      previous = parseProjectMap(raw);
    }
    const map = await buildProjectMap(rootPath, { previous });
    await writeProjectState(projectId, PROJECT_MAP_KEY, JSON.stringify(map));
    loadedProjects.add(projectId);
    projectMapState.update((state) =>
      state.projectId === projectId
        ? { ...state, rootPath, map, building: false, error: null, explanation: null }
        : state,
    );
    return map;
  } catch (err) {
    projectMapState.update((state) => ({
      ...state,
      building: false,
      error: errorText(err),
    }));
    return null;
  }
}

/** Generate the deterministic explanation for the current index on demand. */
export function explainProjectMapNow(focusPath?: string | null): string | null {
  const state = get(projectMapState);
  if (!state.map) return null;
  const text = explainProjectMap(state.map, focusPath);
  projectMapState.update((current) =>
    current.projectId === state.projectId ? { ...current, explanation: text } : current,
  );
  return text;
}

export function clearProjectMapExplanation(): void {
  projectMapState.update((state) => (state.explanation === null ? state : { ...state, explanation: null }));
}
