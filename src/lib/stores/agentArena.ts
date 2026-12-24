/**
 * Agent Arena + opt-in exploratory test runs.
 *
 * Explicit selection is the contract: an Arena run starts only with at least
 * two selected agents AND `confirmed: true`; an exploratory run starts only
 * with one explicitly chosen agent AND `confirmed: true`. Nothing here spawns
 * an agent from loading state, polling or idle rendering. Each competitor gets
 * its own Arena folder or an isolated Git worktree.
 */
import { derived, get, writable } from '$lib/stores/storeCompat';
import { readProjectState, writeProjectState } from '$lib/services/project-state';
import { activeConnection, remoteTarget } from '$lib/stores/remoteWorkspace';
import type { WorktreeInfo } from '$lib/services/orchestrator/worktree-manager';

export const ARENA_KEY = 'arena.json';
export const ARENA_MAX_RUNS = 20;

export type AgentRunMode = 'arena' | 'exploratory';

export interface ArenaAgentSelection {
  /** Agent CLI command, e.g. `codex`, `claude`. */
  command: string;
  model?: string;
  effort?: string;
  /** Display name shown in the UI and saved history. */
  name: string;
}

export interface ArenaCompetitor extends ArenaAgentSelection {
  worktreePath: string | null;
  branch: string | null;
  sessionId: number | null;
  chatId?: string;
  error?: string;
}

export interface ArenaRun {
  id: string;
  mode: AgentRunMode;
  task: string;
  createdAt: number;
  matchName?: string;
  /** The project the run started from. Missing for runs in empty folders. */
  project?: { id: string; name: string };
  ranks?: number[]; // Indexed by competitor, zero means unranked.
  competitors: ArenaCompetitor[];
}

export interface ArenaState {
  projectId: string;
  runs: ArenaRun[];
  loading: boolean;
  launching: boolean;
  error: string | null;
}

const EMPTY: ArenaState = {
  projectId: '',
  runs: [],
  loading: false,
  launching: false,
  error: null,
};

// The sidebar follows Arena across workspace switches. Reading history must
// never switch the active project or start a provider.
const historyByProject = writable(new Map<string, ArenaRun[]>());
export const arenaHistory = derived(historyByProject, history =>
  [...history.values()].flat().filter(run => run.mode === 'arena')
    .sort((a, b) => b.createdAt - a.createdAt));
export const arenaDraftId = writable(0);

/** Whether the run used its own Arena folders. A run that did not used worktrees of its project. */
export function inArenaFolders(run: Pick<ArenaRun, 'competitors'>): boolean {
  return run.competitors.some(c => /[\\/](?:Spacron Arena|\.spacron[\\/]scratch[\\/]arena)[\\/]/i.test(c.worktreePath ?? ''));
}

/** Runs from before the project was saved with them: a worktree run is kept under its project, and its path names it. */
function withProject(projectId: string, run: ArenaRun): ArenaRun {
  if (run.project || inArenaFolders(run)) return run;
  const name = run.competitors.map(c =>
    /([^\\/]+)[\\/]\.spacron[\\/]worktrees[\\/]|\.spacron-worktrees[\\/]([^\\/]+)[\\/]/.exec(c.worktreePath ?? ''))
    .map(match => match?.[1] ?? match?.[2]).find(Boolean);
  return name ? { ...run, project: { id: projectId, name } } : run;
}

function rememberRuns(projectId: string, runs: ArenaRun[]) {
  historyByProject.update(history => new Map(history).set(projectId, runs.map(run => withProject(projectId, run))));
}

export async function preloadArenaHistory(projectId: string) {
  if (!projectId || get(historyByProject).has(projectId)) return;
  const raw = await readProjectState(projectId, null, ARENA_KEY);
  if (raw && !get(historyByProject).has(projectId)) rememberRuns(projectId, parseArenaRuns(raw));
}

export const selectedArenaRun = writable<string | null>(null);
export const arenaSending = writable<Set<string>>(new Set());
export const arenaChatErrors = writable<Record<string, string>>({});
export const arenaState = writable<ArenaState>(EMPTY);

const loadedProjects = new Set<string>();

export function __resetArenaStoreForTests(): void {
  loadedProjects.clear();
  historyByProject.set(new Map());
  selectedArenaRun.set(null);
  arenaState.set(EMPTY);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function normalizeSelection(raw: unknown): ArenaAgentSelection | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.command !== 'string' || !value.command.trim()) return null;
  if (typeof value.name !== 'string' || !value.name.trim()) return null;
  const model = typeof value.model === 'string' ? value.model.trim() : '';
  const effort = typeof value.effort === 'string' ? value.effort.trim() : '';
  return { ...(effort ? { effort } : {}), ...(model ? { model } : {}), command: value.command.trim(), name: value.name.trim() };
}

export function suggestMatchName(task: string): string {
  const topics: [RegExp, string][] = [
    [/\blanding page\b/i, 'Landing Page'],
    [/\bdashboard\b/i, 'Dashboard'],
    [/\bportfolio\b/i, 'Portfolio'],
    [/\b(game|gaming)\b/i, 'Game'],
    [/\b(website|web site|homepage)\b/i, 'Website'],
    [/\bAPI\b/i, 'API'],
    [/\b(mobile|android|ios)\b/i, 'Mobile App'],
    [/\b(debug|bug|fix)\b/i, 'Debugging'],
  ];
  const topic = topics.find(([pattern]) => pattern.test(task))?.[1];
  if (topic) return topic + ' Challenge';
  const words = (task.match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word => !/^(i|a|the|an|to|of|please|for|me|build|create|design|make|can|you|want|with|and|help|need|my|this|is|using)$/i.test(word))
    .slice(0, 3).map(word => word[0].toUpperCase() + word.slice(1));
  return (words.join(' ').slice(0, 28).trim() || 'Coding') + ' Challenge';
}

function sanitizeRun(raw: unknown): ArenaRun | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || typeof value.task !== 'string') return null;
  if (value.mode !== 'arena' && value.mode !== 'exploratory') return null;
  if (!Array.isArray(value.competitors)) return null;
  const competitors: ArenaCompetitor[] = [];
  for (const item of value.competitors) {
    const selection = normalizeSelection(item);
    if (!selection) continue;
    const c = item as Record<string, unknown>;
    competitors.push({
      ...selection,
      worktreePath: typeof c.worktreePath === 'string' ? c.worktreePath : null,
      branch: typeof c.branch === 'string' ? c.branch : null,
      ...(typeof c.chatId === 'string' && c.chatId ? { chatId: c.chatId } : {}),
      sessionId: typeof c.sessionId === 'number' ? c.sessionId : null,
      ...(typeof c.error === 'string' && c.error ? { error: c.error } : {}),
    });
  }
  if (competitors.length === 0) return null;
  const project = value.project as { id?: unknown; name?: unknown } | null | undefined;
  return {
    id: value.id,
    mode: value.mode,
    task: value.task,
    ...(value.mode === 'arena' ? { matchName: typeof value.matchName === 'string' && value.matchName.trim()
      ? value.matchName.trim().slice(0, 48) : suggestMatchName(value.task) } : {}),
    ...(Array.isArray(value.ranks) && value.ranks.length === competitors.length &&
      value.ranks.every((rank, i, list) => Number.isInteger(rank) && rank >= 0 && rank <= competitors.length &&
        (!rank || list.indexOf(rank) === i)) ? { ranks: value.ranks } : {}),
    ...(typeof project?.id === 'string' && typeof project.name === 'string'
      ? { project: { id: project.id, name: project.name } } : {}),
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
    competitors,
  };
}

export function parseArenaRuns(raw: string | null): ArenaRun[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { runs?: unknown };
    if (!parsed || !Array.isArray(parsed.runs)) return [];
    return parsed.runs
      .map(sanitizeRun)
      .filter((run): run is ArenaRun => run !== null)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, ARENA_MAX_RUNS);
  } catch {
    return [];
  }
}

export async function loadArena(
  projectId: string,
  rootPath?: string | null,
  force = false,
): Promise<ArenaRun[]> {
  if (!projectId) return [];
  const current = get(arenaState);
  if (!force && loadedProjects.has(projectId) && current.projectId === projectId) return current.runs;
  // Keep runs for the same project while reloading; clear when switching.
  arenaState.set({
    ...EMPTY,
    projectId,
    launching: current.launching,
    loading: true,
    runs: current.projectId === projectId ? current.runs : [],
  });
  let raw: string | null = null;
  try {
    raw = await readProjectState(projectId, rootPath ?? null, ARENA_KEY);
  } catch {
    raw = null;
  }
  const runs = parseArenaRuns(raw);
  loadedProjects.add(projectId);
  rememberRuns(projectId, runs);
  arenaState.update((state) =>
    state.projectId === projectId ? { ...state, runs, loading: false } : state,
  );
  return runs;
}

async function persistRuns(projectId: string, runs: ArenaRun[], deleting = false): Promise<void> {
  const bounded = runs.slice(0, ARENA_MAX_RUNS);
  const content = JSON.stringify({ runs: bounded });
  if (deleting) await writeProjectState(projectId, ARENA_KEY, content, { throwOnError: true });
  rememberRuns(projectId, bounded);
  arenaState.update((state) =>
    state.projectId === projectId ? { ...state, runs: bounded } : state,
  );
  if (!deleting) await writeProjectState(projectId, ARENA_KEY, content);
}

export interface ArenaRunDeps {
  random: () => number;
  /** `source` is a project id, or on a server the project's folder there. */
  prepareArena: (run: string, count: number, source: string | null, name?: string) => Promise<{ id: string; root_path: string; run_path?: string }>;
  createWorktree: (args: {
    projectId: string;
    taskId: string;
    label: string;
  }) => Promise<WorktreeInfo>;
  spawnAgent: (
    command: string,
    options: { competitorNumber?: number; effort?: string; model?: string; projectId: string; worktreePath: string; prompt: string; view: 'chat' | 'terminal' },
  ) => Promise<number | string | null>;
}

const defaultDeps: ArenaRunDeps = {
  random: Math.random,
  prepareArena: async (run, count, source, name) => {
    const { prepareArenaProject, prepareServerArena } = await import('$lib/services/arena-project');
    const server = get(activeConnection);
    return server ? prepareServerArena(server.id, count, source, name ?? run) : prepareArenaProject(run, count, source, name);
  },
  createWorktree: async (args) => {
    const { createTaskWorktree } = await import('$lib/services/orchestrator/worktree-manager');
    return createTaskWorktree({
      projectId: args.projectId,
      taskId: args.taskId,
      label: args.label,
    });
  },
  spawnAgent: async (command, options) => {
    if (options.view === 'chat') {
      const { structuredChatAgentFor } = await import('$lib/services/structured-chat/panes');
      const { structuredChatProvider } = await import('$lib/services/structured-chat/registry');
      const provider = structuredChatAgentFor(command);
      if (!provider || !structuredChatProvider(provider)) throw new Error(`${command} does not support Chat mode.`);
      const { createProjectListChatRecord } = await import('$lib/services/structured-chat/session-store');
      const { sendStandaloneStructuredMessage } = await import('$lib/services/structured-chat/standalone-structured');
      const record = createProjectListChatRecord({
        arena: true, competitorNumber: options.competitorNumber, provider, projectId: options.projectId, cwd: options.worktreePath, model: options.model, effort: options.effort,
      });
      // Sending can last an entire turn. Let every competitor start independently.
      arenaSending.update(ids => new Set(ids).add(record.id));
      void sendStandaloneStructuredMessage(record.id, options.prompt).catch(error => {
        arenaChatErrors.update(errors => ({ ...errors, [record.id]: errorText(error) }));
      }).finally(() => arenaSending.update(ids => {
        const next = new Set(ids);
        next.delete(record.id);
        return next;
      }));
      return record.id;
    }
    const { quickSpawnAgent } = await import('$lib/services/quick-spawn');
    return quickSpawnAgent(command, { ...options, prompt: options.prompt });
  },
};

function arenaPrompt(mode: AgentRunMode, task: string, folder?: string): string {
  return [
    mode === 'arena'
      ? 'You are one competitor in a Spacron Agent Arena run.'
      : 'Run an exploratory verification pass on this project.',
    `Task: ${task.trim()}`,
    folder ? `Work only in your assigned Arena folder: ${folder}. Do not access sibling folders. Git is not required.` :
    'Work only in this isolated worktree. Do not stage, merge or modify the main checkout.',
    ...(mode === 'arena' ? ['For web tasks, leave a previewable index.html at the root or in dist, build or out, with relative asset URLs when possible.'] : []),
    'When finished, summarise what you changed and how you checked it.',
  ].join('\n');
}

function slugName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return slug || 'agent';
}

export type ArenaPlacement = 'empty' | 'copy' | 'git';

async function launchRun(
  projectId: string,
  rootPath: string | null | undefined,
  mode: AgentRunMode,
  task: string,
  agents: Array<ArenaAgentSelection | null | undefined>,
  deps?: Partial<ArenaRunDeps>,
  placement: ArenaPlacement = 'git',
  matchName?: string,
): Promise<{ run: ArenaRun | null; error?: string }> {
  const trimmedTask = task.trim().slice(0, 4000);
  if (!trimmedTask) return { run: null, error: 'Describe the task before starting.' };
  const selected: ArenaAgentSelection[] = [];
  const seen = new Set<string>();
  for (const raw of agents) {
    const agent = normalizeSelection(raw);
    if (!agent) return { run: null, error: 'Choose each agent explicitly from the list.' };
    const key = JSON.stringify([agent.command, agent.model, agent.effort]);
    if (seen.has(key)) return { run: null, error: `Select ${agent.name} with this model and reasoning level only once.` };
    seen.add(key);
    selected.push(agent);
  }
  const minimum = mode === 'arena' ? 2 : 1;
  if (selected.length < minimum) {
    return {
      run: null,
      error: mode === 'arena' ? 'Select at least two competing agents.' : 'Choose one agent for the exploratory run.',
    };
  }
  // Agents start on the connected server, so their folders have to be there too.
  const onServer = projectId.startsWith('remote:');
  const connected = Boolean(get(remoteTarget));
  if (connected && !onServer && placement !== 'empty') {
    return { run: null, error: 'You are connected to a server. Open a project on that server, or start with empty folders.' };
  }
  if (!connected && onServer) {
    return { run: null, error: 'Reconnect to the server before starting this run.' };
  }
  const project = projectId && placement !== 'empty'
    ? { id: projectId, name: rootPath?.split(/[\\/]/).filter(Boolean).pop() ?? '' } : null;
  if (get(arenaState).launching) {
    return { run: null, error: 'A run is already starting. Wait for it to finish.' };
  }
  const mergedDeps: ArenaRunDeps = { ...defaultDeps, ...(deps ?? {}) };
  const now = Date.now();
  const id = `${mode === 'arena' ? 'arena' : 'explore'}-${now.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;
  arenaState.update((state) => ({
    ...state,
    projectId,
    launching: true,
    error: null,
    ...(state.projectId === projectId ? {} : { runs: [] }),
  }));
  try {
    let runFolder: string | undefined;
    if (placement !== 'git') {
      const arena = await mergedDeps.prepareArena(
        id,
        selected.length,
        // A server knows its folders, not this computer's project ids.
        placement === 'copy' ? (connected ? rootPath ?? null : projectId) : null,
        matchName?.trim() || trimmedTask,
      );
      projectId = arena.id;
      const separator = arena.root_path.includes('\\') ? '\\' : '/';
      runFolder = arena.run_path
        ? (arena.run_path.endsWith(separator) ? arena.run_path : arena.run_path + separator)
        : arena.root_path + separator + id + separator;
      await loadArena(projectId, arena.root_path);
      arenaState.update(state => ({ ...state, launching: true }));
    }
    // Independent Fisher-Yates draws: forcing a different order would make
    // two-agent rematches predictable. Never reshuffle a saved run.
    if (mode === 'arena') {
      for (let i = selected.length - 1; i > 0; i--) {
        const j = Math.floor(mergedDeps.random() * (i + 1));
        [selected[i], selected[j]] = [selected[j], selected[i]];
      }
    }
    const competitors: ArenaCompetitor[] = [];
    for (let index = 0; index < selected.length; index += 1) {
      const agent = selected[index];
      let worktree: { path: string; branch: string | null } | null = null;
      try {
        worktree = runFolder ? { path: runFolder + (index + 1), branch: null } : await mergedDeps.createWorktree({
          projectId,
          taskId: `${id}-${index + 1}`,
          label: `${mode === 'arena' ? 'arena' : 'explore'}-${slugName(agent.name)}${agent.model ? '-' + (index + 1) : ''}`,
        });
        const sessionId = await mergedDeps.spawnAgent(agent.command, {
          ...(mode === 'arena' ? { competitorNumber: index + 1 } : {}),
          projectId,
          worktreePath: worktree.path,
          ...(agent.model ? { model: agent.model } : {}),
          ...(agent.effort ? { effort: agent.effort } : {}),
          prompt: arenaPrompt(mode, trimmedTask, runFolder ? worktree.path : undefined),
          view: mode === 'arena' ? 'chat' : 'terminal',
        });
        competitors.push({
          ...agent,
          worktreePath: worktree.path,
          branch: worktree.branch,
          sessionId: typeof sessionId === 'number' ? sessionId : null,
          ...(typeof sessionId === 'string' ? { chatId: sessionId } : {}),
          ...(sessionId === null ? { error: `${agent.name} did not start.` } : {}),
        });
      } catch (err) {
        competitors.push({
          ...agent,
          worktreePath: worktree?.path ?? null,
          branch: worktree?.branch ?? null,
          sessionId: null,
          error: errorText(err),
        });
      }
    }
    const run: ArenaRun = {
      id, mode, task: trimmedTask, createdAt: now, competitors,
      ...(project ? { project } : {}),
      ...(mode === 'arena' ? { matchName: matchName?.trim().slice(0, 48) || suggestMatchName(trimmedTask) } : {}),
    };
    const existing = get(arenaState).projectId === projectId ? get(arenaState).runs : [];
    await persistRuns(projectId, [run, ...existing.filter((item) => item.id !== id)]);
    arenaState.update((state) => ({ ...state, launching: false, error: null }));
    if (mode === 'arena') selectedArenaRun.set(run.id);
    return { run };
  } catch (err) {
    const error = errorText(err);
    arenaState.update((state) => ({ ...state, launching: false, error }));
    return { run: null, error };
  }
}

/**
 * Start an Arena run with explicitly selected competing agents. Requires
 * `confirmed === true`; returns an error without creating worktrees or
 * launching any agent otherwise.
 */
export async function startArenaRun(
  projectId: string,
  rootPath: string | null | undefined,
  input: {
    task: string;
    agents: ArenaAgentSelection[];
    placement?: ArenaPlacement;
    matchName?: string;
    confirmed: boolean;
  },
  deps?: Partial<ArenaRunDeps>,
): Promise<{ run: ArenaRun | null; error?: string }> {
  if (!projectId && input.placement !== 'empty') return { run: null, error: 'Open a project first.' };
  if (input.confirmed !== true) {
    return { run: null, error: 'Confirm that you want to start the selected agents.' };
  }
  if (projectId && (!input.placement || input.placement === 'git')) await loadArena(projectId, rootPath);
  return launchRun(projectId, rootPath, 'arena', input.task, input.agents, deps, input.placement, input.matchName);
}

/** Start one explicitly chosen paid exploratory run, only with confirmation. */
export async function startExploratoryRun(
  projectId: string,
  rootPath: string | null | undefined,
  input: {
    task: string;
    agent: ArenaAgentSelection | null;
    confirmed: boolean;
  },
  deps?: Partial<ArenaRunDeps>,
): Promise<{ run: ArenaRun | null; error?: string }> {
  if (!projectId) return { run: null, error: 'Open a project first.' };
  if (input.confirmed !== true) {
    return { run: null, error: 'Confirm that this exploratory run may use paid model usage.' };
  }
  if (!input.agent) return { run: null, error: 'Choose one agent for the exploratory run.' };
  if (!loadedProjects.has(projectId)) await loadArena(projectId, rootPath);
  return launchRun(projectId, rootPath, 'exploratory', input.task, [input.agent], deps);
}

export async function deleteArenaRun(
  projectId: string,
  runId: string,
  rootPath?: string | null,
): Promise<void> {
  if (!projectId || !runId) return;
  if (get(arenaState).projectId !== projectId) await loadArena(projectId, rootPath);
  const next = get(arenaState).runs.filter((run) => run.id !== runId);
  await persistRuns(projectId, next, true);
}

// History combines several projects, so use the run's owner even when another
// project is active. A stale confirmation must never delete a different chat.
let historyEdit = Promise.resolve();

export function rankCompetitor(run: ArenaRun, index: number, place: number) {
  const pending = historyEdit.then(async () => {
    const owner = [...get(historyByProject)].find(([, runs]) => runs.some(r => r.competitors === run.competitors));
    if (!owner || !run.competitors[index] || !Number.isInteger(place) || place < 0 || place > run.competitors.length)
      throw new Error('Match changed. Reopen it to rank competitors.');
    const [projectId, runs] = owner;
    const next = runs.map(r => {
      if (r.competitors !== run.competitors) return r;
      const ranks = r.competitors.map((_, i) => r.ranks?.[i] ?? 0);
      const previous = place ? ranks.indexOf(place) : -1;
      if (previous >= 0) ranks[previous] = ranks[index];
      ranks[index] = place;
      return { ...r, ranks };
    });
    await persistRuns(projectId, next, true);
  });
  historyEdit = pending.catch(() => {});
  return pending;
}

export function renameArenaRun(run: ArenaRun, name: string) {
  const pending = historyEdit.then(async () => {
    const matchName = name.trim().slice(0, 48);
    if (!matchName) return;
    const owner = [...get(historyByProject)].find(([, runs]) => runs.some(r => r.id === run.id));
    if (!owner) throw new Error('Run changed');
    const [projectId, runs] = owner;
    await persistRuns(projectId, runs.map(r => r.id === run.id ? { ...r, matchName } : r), true);
  });
  historyEdit = pending.catch(() => {});
  return pending;
}

export function deleteArenaChats(run: ArenaRun, competitor?: ArenaCompetitor) {
  const pending = historyEdit.then(() => removeArenaChats(run, competitor));
  historyEdit = pending.catch(() => {});
  return pending;
}

async function removeArenaChats(run: ArenaRun, competitor?: ArenaCompetitor) {
  const owner = [...get(historyByProject)].find(([, runs]) => runs.includes(run));
  if (!owner || (competitor && !run.competitors.includes(competitor))) throw new Error('Run changed');
  const [projectId, runs] = owner;
  const remaining = competitor ? run.competitors.filter(c => c !== competitor) : [];
  const removedRank = competitor && run.ranks?.[run.competitors.indexOf(competitor)];
  const ranks = run.ranks?.filter((_, i) => run.competitors[i] !== competitor)
    .map(rank => removedRank && rank > removedRank ? rank - 1 : rank <= remaining.length ? rank : 0);
  const next = runs.flatMap(r => r !== run ? [r] : remaining.length ? [{ ...run, competitors: remaining, ranks }] : []);
  const { removeStandaloneStructuredChat } = await import('$lib/services/structured-chat/standalone-structured');
  await persistRuns(projectId, next, true);
  if (!remaining.length && get(selectedArenaRun) === run.id) selectedArenaRun.set(null);
  for (const chat of competitor ? [competitor] : run.competitors) {
    if (chat.chatId) await removeStandaloneStructuredChat(chat.chatId);
  }
}
