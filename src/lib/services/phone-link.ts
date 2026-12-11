/**
 * Renderer side of the phone link. The Electron main process owns the socket;
 * this answers the allowlisted requests it forwards and pushes live changes.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isElectronRuntime } from '$lib/platform/bridge';
import { get } from '$lib/stores/storeCompat';
import { agentTurnStates } from '$lib/stores/agentTurnState';
import { sessions } from '$lib/stores/terminal';
import { tasks } from '$lib/stores/tasks';
import { usageState } from '$lib/stores/usage';
import { automationSnapshot } from '$lib/services/automations/automations';
import { visibleBots } from '$lib/services/bots/bots';
import { listStandaloneStructuredRecords, listStructuredSessions, structuredSessionHistory, structuredSessions } from '$lib/services/structured-chat/session-store';
import { projects } from '$lib/stores/workspace';

export interface PhoneAgentStatus {
  sessionId: number;
  projectId: string | null;
  name: string;
  phase: string;
  since: number | null;
  task: string | null;
  running: boolean;
}

export function snapshotAgentStatus(): PhoneAgentStatus[] {
  const turns = get(agentTurnStates);
  return get(sessions)
    .filter((s) => !s.hidden)
    .map((s) => {
      const turn = turns[s.id];
      return {
        sessionId: s.id,
        projectId: s.projectId ?? null,
        name: s.agentName || s.paneTitle || s.title,
        phase: turn?.phase ?? 'idle',
        since: turn?.since ?? null,
        task: turn?.task ?? s.taskSummary ?? null,
        running: s.isRunning,
      };
    });
}

const MAX_ITEMS = 200;

export function snapshotTasks(projectId?: string) {
  const all = get(tasks).filter((t) => !projectId || t.projectId === projectId);
  const done = all.filter((t) => t.status === 'done').length;
  return {
    progress: { total: all.length, done, doing: all.filter((t) => t.status === 'doing').length },
    // Titles and status only: descriptions can carry prompts or pasted code.
    tasks: all.slice(0, MAX_ITEMS).map((t) => ({
      id: t.id, title: t.title, status: t.status, projectId: t.projectId,
      priority: t.priority ?? null, dueDate: t.dueDate ?? null,
    })),
  };
}

export function snapshotUsage() {
  return {
    lastFetchedAt: get(usageState).lastFetchedAt,
    providers: get(usageState).providers.map((p) => ({
      provider: p.provider, name: p.name, status: p.status, plan: p.plan,
      windows: p.windows.map((w) => ({
        label: w.label, usedPercent: w.usedPercent, windowMinutes: w.windowMinutes,
        resetsAt: w.resetsAtIso ?? (w.resetsAtEpochSecs ? new Date(w.resetsAtEpochSecs * 1000).toISOString() : null),
      })),
    })),
  };
}

export function snapshotAutomationRuns() {
  const a = automationSnapshot();
  return {
    automations: a.automations.slice(0, MAX_ITEMS).map((x) => ({
      id: x.id, name: x.name, enabled: x.enabled, schedule: x.schedule, nextRunAt: x.nextRunAt,
    })),
    runs: [...a.runs].sort((x, y) => y.startedAt - x.startedAt).slice(0, 50).map((r) => ({
      id: r.id, automationId: r.automationId, name: r.name, startedAt: r.startedAt,
      finishedAt: r.finishedAt ?? null, status: r.status,
    })),
  };
}

function handleRequest(method: string, params: unknown): unknown {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
  switch (method) {
    case 'agents.status': return { agents: snapshotAgentStatus().filter((agent) => typeof p.projectId !== 'string' || agent.projectId === p.projectId) };
    case 'tasks.list': return snapshotTasks(typeof p.projectId === 'string' ? p.projectId : undefined);
    case 'usage.limits': return snapshotUsage();
    case 'automations.runs': return snapshotAutomationRuns();
    case 'projects.list': return { projects: Array.from(get(projects).values(), ({ id, name }) => ({ id, name })) };
    case 'chats.list': {
      const names = get(projects);
      const records = p.scope === 'standalone'
        ? listStandaloneStructuredRecords()
        : listStructuredSessions({ projectId: typeof p.projectId === 'string' ? p.projectId : undefined, standalone: false })
          .filter((record) => !record.side && !record.hidden && record.projectId && names.has(record.projectId));
      return { chats: records.slice(0, MAX_ITEMS).map((record) => ({
        id: record.id, title: record.title || 'Untitled chat', provider: record.provider,
        project: record.projectId ? names.get(record.projectId)?.name : undefined,
        phase: record.turnId ? 'Running' : record.lifecycle,
      })) };
    }
    case 'chats.history': {
      const record = typeof p.id === 'string' && Object.prototype.hasOwnProperty.call(get(structuredSessions), p.id)
        ? get(structuredSessions)[p.id] : undefined;
      if (!record || record.archived || record.hidden || record.side
          || (!record.standalone && (!record.projectId || !get(projects).has(record.projectId)))) {
        throw new Error('Chat is unavailable');
      }
      const history = structuredSessionHistory(record.id, 40);
      return { messages: history.items
        .filter((item) => item.kind === 'user' || item.kind === 'assistant')
        .map(({ id, kind, text }) => ({ id, kind, text: text.length > 8000 ? text.slice(0, 8000) + '…' : text })),
        limited: history.hasMore };
    }
    case 'bots.list': return {
      bots: visibleBots().slice(0, MAX_ITEMS).map(({ id, name, agent, schedule, enabled }) => ({ id, name, agent, schedule, enabled })),
    };
    default: throw new Error(`Unsupported: ${method}`);
  }
}

type AlertKind = 'finished' | 'needs_input' | 'failed';
const ALERT_TEXT: Record<AlertKind, string> = {
  finished: 'finished its turn',
  needs_input: 'needs your input',
  failed: 'hit a failure',
};

/** Fire a push alert when a session's turn newly lands in finished/blocked/failed. */
function watchTurnAlerts(): void {
  const prev = new Map<number, string>();
  let primed = false;
  agentTurnStates.subscribe((states) => {
    const label = (id: number) => {
      const s = get(sessions).find((x) => x.id === id);
      return s?.agentName || s?.paneTitle || s?.title || 'Agent';
    };
    for (const [key, st] of Object.entries(states)) {
      const id = Number(key);
      const marker = `${st.phase}@${st.since}`;
      const before = prev.get(id);
      prev.set(id, marker);
      if (!primed || before === marker) continue;
      const kind: AlertKind | null =
        st.phase === 'finished' ? 'finished' : st.phase === 'blocked' ? 'needs_input' : st.phase === 'failed' ? 'failed' : null;
      if (!kind) continue;
      void invoke('phone_link_notify', { kind, title: `${label(id)} ${ALERT_TEXT[kind]}`, body: 'Open Spacron to take a look.' }).catch(() => {});
    }
    primed = true;
  });
}

let started = false;

export function initPhoneLink(): void {
  if (started || !isElectronRuntime()) return;
  started = true;

  void listen<{ reqId: string; method: string; params: unknown }>('phone-link:request', async ({ payload }) => {
    try {
      const result = handleRequest(payload.method, payload.params);
      await invoke('phone_link_reply', { reqId: payload.reqId, result });
    } catch (e) {
      await invoke('phone_link_reply', { reqId: payload.reqId, error: e instanceof Error ? e.message : String(e) });
    }
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = '';
  const push = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const agents = snapshotAgentStatus();
      const key = JSON.stringify(agents);
      if (key === last) return;
      last = key;
      void invoke('phone_link_broadcast', { event: 'agents.status', data: { agents } }).catch(() => {});
    }, 500);
  };
  watchTurnAlerts();
  agentTurnStates.subscribe(push);
  sessions.subscribe(push);
}
