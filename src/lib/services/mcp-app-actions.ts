/**
 * Frontend handlers for Spacron MCP cross-surface actions:
 * - Bots ↔ Projects & Project Chats (list, read, open, task)
 * - Project Chats ↔ Bots (open bot with optional draft)
 * - Bots / Chats ↔ Agent Arena (list agents/runs, open, start duel)
 *
 * Also exports `openSpacronLink` so clicking `spacron-thread://`,
 * `spacron-bot://`, `spacron-project://`, or `spacron-arena://` links in any
 * chat reply navigates seamlessly across surfaces.
 */
import { get } from '$lib/stores/storeCompat';
import { activeProject, openProjectByPath, projects, switchToProject } from '$lib/stores/workspace';
import { arenaOpen, botsOpen } from '$lib/stores/arenaOpen';
import {
  showProjectListChat,
  showStandaloneStructuredChat,
} from '$lib/stores/chatNavigation';
import {
  arenaHistory,
  preloadArenaHistory,
  selectedArenaRun,
  startArenaRun,
  type ArenaAgentSelection,
  type ArenaPlacement,
} from '$lib/stores/agentArena';
import { bots, openBots, queueBotDraft, visibleBots, type Bot } from '$lib/services/bots/bots';
import {
  createProjectListChatRecord,
  findPaneForRecord,
  recordItemsSnapshot,
  structuredSessions,
  type StructuredSessionRecord,
} from '$lib/services/structured-chat/session-store';
import { sendStandaloneStructuredMessage } from '$lib/services/structured-chat/standalone-structured';
import {
  getStructuredAgentEntries,
  loadStructuredAgentModels,
  pickDefaultStructuredAgent,
  resolveStructuredAgentModels,
} from '$lib/services/structured-chat/agent-catalog';
import { structuredChatAgentFor, type StructuredChatAgent } from '$lib/services/structured-chat/panes';
import { resolveReferencedTerminalThreads } from '$lib/services/structured-chat/terminal-threads';
import { typedPrompt } from '$lib/services/side-chat-context';
import type { TerminalChatItem } from '$lib/services/terminal-chat';
import type { Project } from '$lib/types/workspace';

export interface McpAppActionRequest {
  request_id: string;
  action: string;
  args?: Record<string, unknown>;
}

function norm(value: string): string {
  return value.trim().toLowerCase();
}

function stripScheme(raw: string, scheme: string): string {
  const trimmed = raw.trim();
  const prefix = `${scheme}://`;
  return trimmed.toLowerCase().startsWith(prefix) ? trimmed.slice(prefix.length).trim() : trimmed;
}

function allProjects(): Project[] {
  return [...get(projects).values()];
}

function findProject(query: string): Project | undefined {
  const cleaned = stripScheme(query, 'spacron-project');
  const needle = norm(cleaned);
  if (!needle) return undefined;
  const map = get(projects);
  const direct = map.get(cleaned);
  if (direct) return direct;
  const all = [...map.values()];
  return (
    all.find((p) => norm(p.name) === needle)
    ?? all.find((p) => norm(p.root_path) === needle)
    ?? all.find((p) => norm(p.name).includes(needle))
  );
}

function listVisibleThreads(): StructuredSessionRecord[] {
  return Object.values(get(structuredSessions))
    .filter((row) => !row.hidden && !row.archived && !row.arenaMetrics)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function findThread(query: string, projectId?: string): StructuredSessionRecord | undefined {
  const cleaned = stripScheme(query, 'spacron-thread');
  const needle = norm(cleaned);
  if (!needle) return undefined;
  const all = listVisibleThreads();
  const scoped = projectId ? all.filter((r) => r.projectId === projectId) : all;
  return (
    scoped.find((r) => r.id === cleaned)
    ?? all.find((r) => r.id === cleaned)
    ?? scoped.find((r) => norm(r.title || '') === needle)
    ?? scoped.find((r) => norm(r.title || '').includes(needle))
    ?? all.find((r) => norm(r.title || '') === needle)
  );
}

function findBot(query: string): Bot | undefined {
  const cleaned = stripScheme(query, 'spacron-bot');
  const needle = norm(cleaned);
  if (!needle) return undefined;
  const all = visibleBots(get(bots));
  return (
    all.find((b) => b.id === cleaned)
    ?? all.find((b) => norm(b.name) === needle)
    ?? all.find((b) => norm(b.name).includes(needle))
  );
}

function openThreadInUi(thread: StructuredSessionRecord): void {
  arenaOpen.set(false);
  botsOpen.set(false);
  if (thread.standalone || !thread.projectId) {
    showStandaloneStructuredChat(thread.id);
    return;
  }
  switchToProject(thread.projectId);
  showProjectListChat(thread.projectId, thread.id);
}

function resolveAgentProvider(requested?: string): StructuredChatAgent {
  if (!requested?.trim()) return pickDefaultStructuredAgent();
  const direct = structuredChatAgentFor(requested.trim());
  if (direct) return direct;
  const needle = norm(requested);
  const entry = getStructuredAgentEntries().find(
    (a) => norm(a.agent) === needle || norm(a.command) === needle || norm(a.name) === needle,
  );
  if (entry) return entry.agent;
  throw new Error(`Unknown or unsupported chat agent "${requested}".`);
}

/**
 * Open a `spacron-thread://`, `spacron-bot://`, `spacron-project://`, or
 * `spacron-arena://` link inside the app. Returns true if handled.
 */
export async function openSpacronLink(url: string): Promise<boolean> {
  const trimmed = url.trim();
  if (/^spacron-thread:\/\//i.test(trimmed)) {
    const thread = findThread(trimmed);
    if (!thread) return false;
    openThreadInUi(thread);
    return true;
  }
  if (/^spacron-bot:\/\//i.test(trimmed)) {
    const bot = findBot(trimmed);
    if (!bot) return false;
    openBots(bot.id);
    return true;
  }
  if (/^spacron-project:\/\//i.test(trimmed)) {
    const project = findProject(trimmed);
    if (!project) return false;
    arenaOpen.set(false);
    botsOpen.set(false);
    switchToProject(project.id);
    return true;
  }
  if (/^spacron-arena:\/\//i.test(trimmed)) {
    const runId = stripScheme(trimmed, 'spacron-arena');
    botsOpen.set(false);
    arenaOpen.set(true);
    selectedArenaRun.set(runId || null);
    return true;
  }
  return false;
}

export async function handleMcpAppAction(
  action: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  switch (action) {
    case 'list_projects': {
      const current = get(activeProject);
      const threads = listVisibleThreads();
      return allProjects().map((p) => ({
        id: p.id,
        name: p.name,
        rootPath: p.root_path,
        active: current?.id === p.id,
        threadCount: threads.filter((t) => t.projectId === p.id).length,
        link: `spacron-project://${p.id}`,
      }));
    }

    case 'open_project': {
      const raw = typeof args.project === 'string' ? args.project.trim() : '';
      if (!raw) throw new Error('Provide a project id, name, or folder path.');
      let project = findProject(raw);
      if (!project && (/^([a-zA-Z]:[\\/]|\/)/.test(raw))) {
        await openProjectByPath(raw);
        project = findProject(raw) ?? get(activeProject) ?? undefined;
      }
      if (!project) throw new Error(`No project matching "${raw}". Use list_projects to see open projects.`);
      arenaOpen.set(false);
      botsOpen.set(false);
      switchToProject(project.id);
      return {
        opened: true,
        id: project.id,
        name: project.name,
        rootPath: project.root_path,
        link: `spacron-project://${project.id}`,
      };
    }

    case 'list_project_threads': {
      const projectQuery = typeof args.project === 'string' ? args.project.trim() : '';
      const includeStandalone = typeof args.include_standalone === 'boolean'
        ? args.include_standalone
        : !projectQuery;
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 30));
      const projectMap = get(projects);
      let filterProjectId: string | undefined;
      if (projectQuery) {
        const match = findProject(projectQuery);
        if (!match) throw new Error(`No project matching "${projectQuery}". Use list_projects to see open projects.`);
        filterProjectId = match.id;
      }
      const rows = listVisibleThreads()
        .filter((row) => {
          if (filterProjectId) return row.projectId === filterProjectId;
          if (!includeStandalone && (row.standalone || !row.projectId)) return false;
          return true;
        })
        .slice(0, limit);
      return rows.map((row) => {
        const proj = row.projectId ? projectMap.get(row.projectId) : undefined;
        return {
          id: row.id,
          title: row.title || 'Untitled',
          projectId: row.projectId ?? null,
          projectName: proj?.name ?? (row.standalone ? 'No Project' : null),
          standalone: Boolean(row.standalone),
          provider: row.provider,
          model: row.model ?? null,
          lifecycle: row.lifecycle ?? 'idle',
          updatedAt: row.updatedAt,
          link: `spacron-thread://${row.id}`,
        };
      });
    }

    case 'read_project_thread': {
      const query = typeof args.thread === 'string' ? args.thread.trim() : '';
      if (!query) throw new Error('Provide a thread id or title.');
      const thread = findThread(query);
      if (!thread) throw new Error(`No thread matching "${query}". Use list_project_threads to see available threads.`);
      const limit = Math.max(1, Math.min(60, Number(args.limit) || 20));
      const terminalItems = await resolveReferencedTerminalThreads([thread.id], [thread]).catch(() => new Map<string, TerminalChatItem[]>());
      const items: TerminalChatItem[] = terminalItems.get(thread.id) ?? recordItemsSnapshot(thread.id);
      const messages = items
        .filter((item) => item.kind === 'user' || item.kind === 'assistant')
        .map((item) => ({
          role: item.kind,
          text: (item.kind === 'user' ? typedPrompt(item.text ?? '') : (item.text ?? '')).trim().slice(0, 4000),
        }))
        .filter((m) => m.text.length > 0)
        .slice(-limit);
      const proj = thread.projectId ? get(projects).get(thread.projectId) : undefined;
      return {
        id: thread.id,
        title: thread.title || 'Untitled',
        projectId: thread.projectId ?? null,
        projectName: proj?.name ?? (thread.standalone ? 'No Project' : null),
        provider: thread.provider,
        lifecycle: thread.lifecycle ?? 'idle',
        link: `spacron-thread://${thread.id}`,
        messages,
      };
    }

    case 'open_project_thread': {
      const query = typeof args.thread === 'string' ? args.thread.trim() : '';
      if (!query) throw new Error('Provide a thread id or title.');
      const thread = findThread(query);
      if (!thread) throw new Error(`No thread matching "${query}". Use list_project_threads to see available threads.`);
      openThreadInUi(thread);
      const proj = thread.projectId ? get(projects).get(thread.projectId) : undefined;
      return {
        opened: true,
        id: thread.id,
        title: thread.title || 'Untitled',
        projectId: thread.projectId ?? null,
        projectName: proj?.name ?? (thread.standalone ? 'No Project' : null),
        link: `spacron-thread://${thread.id}`,
      };
    }

    case 'task_project_thread': {
      const message = typeof args.message === 'string' ? args.message.trim() : '';
      if (!message) throw new Error('Provide a message/task to send.');
      const shouldOpen = args.open !== false;
      const projectQuery = typeof args.project === 'string' ? args.project.trim() : '';
      const threadQuery = typeof args.thread === 'string' ? args.thread.trim() : '';
      const requestedAgent = typeof args.agent === 'string' ? args.agent.trim() : '';

      let project = projectQuery ? findProject(projectQuery) : undefined;
      if (projectQuery && !project) {
        throw new Error(`No project matching "${projectQuery}". Use list_projects to see open projects.`);
      }

      let record: StructuredSessionRecord | undefined;
      let created = false;

      if (threadQuery) {
        record = findThread(threadQuery, project?.id);
        if (!record) {
          throw new Error(`No thread matching "${threadQuery}". Use list_project_threads to see available threads.`);
        }
        if (!project && record.projectId) {
          project = get(projects).get(record.projectId);
        }
      } else {
        project = project ?? get(activeProject) ?? undefined;
        if (!project) {
          throw new Error('Specify a project (see list_projects) or open a project first.');
        }
        const provider = resolveAgentProvider(requestedAgent);
        record = createProjectListChatRecord({
          provider,
          projectId: project.id,
          cwd: project.root_path,
        });
        created = true;
      }

      if (shouldOpen) {
        openThreadInUi(record);
      }

      // Dispatch the prompt asynchronously so long coding turns do not time out
      // the caller's MCP request while the thread works live in Spacron.
      const targetId = record.id;
      const boundPane = findPaneForRecord(targetId);
      if (boundPane !== null) {
        const { getStructuredChat, sendStructuredChat, steerStructuredChat } = await import('$lib/services/structured-chat/registry');
        const live = getStructuredChat(record.provider, boundPane);
        if (live && (live.status === 'ready' || live.status === 'working')) {
          const dispatch = live.status === 'working'
            ? steerStructuredChat(record.provider, boundPane, message)
            : sendStructuredChat(record.provider, boundPane, message);
          void dispatch.catch((err) => console.warn('[mcp-app-actions] Thread task failed:', err));
        } else {
          void sendStandaloneStructuredMessage(targetId, message)
            .catch((err) => console.warn('[mcp-app-actions] Thread task failed:', err));
        }
      } else {
        void sendStandaloneStructuredMessage(targetId, message)
          .catch((err) => console.warn('[mcp-app-actions] Thread task failed:', err));
      }

      return {
        started: true,
        created,
        threadId: record.id,
        title: record.title || message.slice(0, 60),
        projectId: project?.id ?? record.projectId ?? null,
        projectName: project?.name ?? null,
        provider: record.provider,
        opened: shouldOpen,
        link: `spacron-thread://${record.id}`,
      };
    }

    case 'open_bot': {
      const botQuery = typeof args.bot === 'string' ? args.bot.trim() : '';
      const draft = typeof args.draft === 'string' ? args.draft.trim() : '';
      if (!botQuery) {
        openBots(null);
        return { opened: true, botId: null };
      }
      const bot = findBot(botQuery);
      if (!bot) throw new Error(`No bot matching "${botQuery}". Use list_bots to see available bots.`);
      if (draft) queueBotDraft(bot.id, draft);
      openBots(bot.id);
      return {
        opened: true,
        botId: bot.id,
        name: bot.name,
        draftQueued: Boolean(draft),
        link: `spacron-bot://${bot.id}`,
      };
    }

    case 'list_arena_agents': {
      const entries = getStructuredAgentEntries();
      return Promise.all(entries.map(async (entry) => {
        let models = resolveStructuredAgentModels(entry.agent);
        if (entry.installed && models.length === 0) {
          models = await loadStructuredAgentModels(entry.agent).catch(() => []);
        }
        return {
          command: entry.command,
          agent: entry.agent,
          name: entry.name,
          installed: entry.installed,
          models: models
            .filter((m) => m.supported !== false)
            .slice(0, 40)
            .map((m) => ({
              id: m.id,
              label: m.label,
              isDefault: Boolean(m.isDefault),
              ...(m.reasoningEfforts?.length
                ? { reasoningEfforts: m.reasoningEfforts.filter((e) => e !== 'default') }
                : {}),
            })),
        };
      }));
    }

    case 'list_arena_runs': {
      const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
      await Promise.all(allProjects().map((p) => preloadArenaHistory(p.id).catch(() => {})));
      return get(arenaHistory).slice(0, limit).map((run) => ({
        id: run.id,
        matchName: run.matchName ?? run.task.slice(0, 48),
        task: run.task,
        project: run.project ?? null,
        createdAt: run.createdAt,
        link: `spacron-arena://${run.id}`,
        competitors: run.competitors.map((c, idx) => ({
          name: c.name,
          command: c.command,
          model: c.model ?? null,
          effort: c.effort ?? null,
          error: c.error ?? null,
          rank: run.ranks?.[idx] ?? 0,
        })),
      }));
    }

    case 'open_arena': {
      const runId = typeof args.run_id === 'string' ? stripScheme(args.run_id, 'spacron-arena') : '';
      botsOpen.set(false);
      arenaOpen.set(true);
      selectedArenaRun.set(runId || null);
      return {
        opened: true,
        runId: runId || null,
        link: runId ? `spacron-arena://${runId}` : 'spacron-arena://',
      };
    }

    case 'start_arena_duel': {
      const task = typeof args.task === 'string' ? args.task.trim() : '';
      if (!task) throw new Error('Describe the task for the Agent Arena duel.');
      const rawAgents = Array.isArray(args.agents) ? args.agents : [];
      if (rawAgents.length < 2) {
        throw new Error('Provide at least two competing agents in "agents". Use list_arena_agents to see installed agents.');
      }

      const catalog = getStructuredAgentEntries();
      const resolvedAgents: ArenaAgentSelection[] = await Promise.all(rawAgents.map(async (raw) => {
        if (!raw || typeof raw !== 'object') {
          throw new Error('Each agent entry must be an object with at least a "command" field.');
        }
        const entry = raw as Record<string, unknown>;
        const query = typeof entry.command === 'string'
          ? entry.command.trim()
          : typeof entry.name === 'string'
            ? entry.name.trim()
            : '';
        if (!query) throw new Error('Each competitor needs a "command" (e.g. "claude", "codex", "agy", "gemini").');
        const needle = norm(query);
        const match = catalog.find(
          (a) => norm(a.command) === needle || norm(a.agent) === needle || norm(a.name) === needle,
        );
        if (!match) {
          throw new Error(`Unknown Arena agent "${query}". Use list_arena_agents to see available agents.`);
        }
        if (!match.installed) {
          throw new Error(`${match.name} is not installed on this machine.`);
        }
        let models = resolveStructuredAgentModels(match.agent);
        if (models.length === 0) {
          models = await loadStructuredAgentModels(match.agent).catch(() => []);
        }
        const supportedModels = models.filter((m) => m.supported !== false);
        const rawModel = typeof entry.model === 'string' ? entry.model.trim() : '';
        let rawEffort = typeof entry.effort === 'string' ? entry.effort.trim() : '';
        let modelQuery = rawModel;
        // Support combined strings like "Gemini Helium (Medium)" by extracting trailing effort.
        const combined = modelQuery.match(/^(.+?)\s*\((minimal|low|medium|high|xhigh|max|ultra)\)$/i);
        if (combined) {
          modelQuery = combined[1].trim();
          if (!rawEffort) rawEffort = combined[2].trim();
        }
        const matchedModel = modelQuery
          ? (supportedModels.find((m) => norm(m.id) === norm(modelQuery))
            ?? supportedModels.find((m) => norm(m.label) === norm(modelQuery))
            ?? supportedModels.find((m) => norm(m.label).includes(norm(modelQuery)) || norm(m.id).includes(norm(modelQuery))))
          : (supportedModels.find((m) => m.isDefault) ?? supportedModels[0]);
        const model = matchedModel?.id ?? (modelQuery || undefined);
        const availableEfforts = matchedModel?.reasoningEfforts?.filter((e) => e !== 'default') ?? [];
        const effort = rawEffort
          ? (availableEfforts.find((e) => norm(e) === norm(rawEffort)) ?? rawEffort.toLowerCase())
          : undefined;
        return {
          command: match.command,
          name: match.name,
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
        };
      }));

      const projectQuery = typeof args.project === 'string' ? args.project.trim() : '';
      let project: Project | undefined;
      if (projectQuery) {
        project = findProject(projectQuery);
        if (!project) throw new Error(`No project matching "${projectQuery}". Use list_projects to see open projects.`);
      }

      const rawPlacement = typeof args.placement === 'string' ? args.placement.trim().toLowerCase() : '';
      const placement: ArenaPlacement = rawPlacement === 'git' || rawPlacement === 'copy' || rawPlacement === 'empty'
        ? rawPlacement
        : project
          ? 'copy'
          : 'empty';

      if (placement !== 'empty' && !project) {
        project = get(activeProject) ?? undefined;
        if (!project) throw new Error(`Placement "${placement}" requires a project. Specify "project" or use placement "empty".`);
      }

      const matchName = typeof args.match_name === 'string' && args.match_name.trim()
        ? args.match_name.trim()
        : undefined;

      // Bring the Agent Arena into view so the user watches the duel launch seamlessly.
      botsOpen.set(false);
      arenaOpen.set(true);

      const { run, error } = await startArenaRun(
        project?.id ?? '',
        project?.root_path ?? null,
        {
          task,
          agents: resolvedAgents,
          placement,
          matchName,
          confirmed: true,
        },
      );

      if (error || !run) {
        throw new Error(error || 'Could not start the Agent Arena duel.');
      }

      return {
        started: true,
        runId: run.id,
        matchName: run.matchName ?? run.task.slice(0, 48),
        task: run.task,
        placement,
        project: run.project ?? null,
        link: `spacron-arena://${run.id}`,
        competitors: run.competitors.map((c) => ({
          name: c.name,
          command: c.command,
          model: c.model ?? null,
          error: c.error ?? null,
        })),
      };
    }

    default:
      throw new Error(`Unknown Spacron app action: "${action}".`);
  }
}
