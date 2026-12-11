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

function handleRequest(method: string): unknown {
  if (method === 'agents.status') return { agents: snapshotAgentStatus() };
  throw new Error(`Unsupported: ${method}`);
}

let started = false;

export function initPhoneLink(): void {
  if (started || !isElectronRuntime()) return;
  started = true;

  void listen<{ reqId: string; method: string; params: unknown }>('phone-link:request', async ({ payload }) => {
    try {
      const result = handleRequest(payload.method);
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
  agentTurnStates.subscribe(push);
  sessions.subscribe(push);
}
