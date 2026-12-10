import { get } from '$lib/stores/storeCompat';
import {
  allProjectSessions,
  sessions,
  devSessions,
  activeSessionId,
  devActiveSessionId,
  manualPromptTargetId,
  getAgentDisplayName,
  getSessionRoot,
} from '$lib/stores/terminal';
import { getSessionPicks } from '$lib/services/terminal-chat';
import { structuredChatAgentFor } from '$lib/services/structured-chat/panes';
import { getStructuredChat } from '$lib/services/structured-chat/registry';
import { findPaneForRecord, recordForPane } from '$lib/services/structured-chat/session-store';
import { chatScope, projectListChat, selectedStandaloneChatId } from '$lib/stores/chatNavigation';
import { canSendToSharedAgent, sendToSharedAgentChat } from './shared-agent-send';
import { getStructuredAgentEntries } from '$lib/services/structured-chat/agent-catalog';
import { getOpenTerminalSelectionTargets } from './terminal-selection-targets';
import { readTerminalScreen } from './terminal-screen';
import { codexFooterModel } from './terminal-command-output';
import { sideChats } from './structured-chat/side-chats';
import { invoke } from '@tauri-apps/api/core';

export type AgentTarget = {
  id: number;
  sessionId: number;
  name: string;
  preset: string;
  displayName: string;
  isChatView: boolean;
  isDev: boolean;
  lastActivatedAt: number;
  newChatOnly?: boolean;
};

export function getActiveAgentTargets(): AgentTarget[] {
  const candidates: AgentTarget[] = getOpenTerminalSelectionTargets()
    .filter(({ command }) => canSendToSharedAgent(command))
    .map(({ id, command, label, view, isDev, lastActivatedAt }) => ({
      id, sessionId: id, preset: command, name: getAgentDisplayName(command) || command,
      displayName: label, isChatView: view === 'Chat', isDev, lastActivatedAt,
    }));

  const selectedRecord = get(projectListChat)?.recordId
    ?? (get(chatScope) === 'standalone' ? get(selectedStandaloneChatId) : null);
  const sharedId = selectedRecord ? findPaneForRecord(selectedRecord) : null;
  const shared = sharedId !== null ? recordForPane(sharedId) : null;
  if (shared && sharedId !== null && !candidates.some((target) => target.id === sharedId) && shared.preset && canSendToSharedAgent(shared.preset)) {
    const name = getAgentDisplayName(shared.preset) || shared.preset;
    candidates.unshift({
      id: sharedId, sessionId: sharedId, name, preset: shared.preset, displayName: name,
      isChatView: true, isDev: false, lastActivatedAt: Date.now(),
    });
  }

  // Put the current shared chat first, followed by the most recent agent choices.
  const activeId = get(manualPromptTargetId) ?? get(activeSessionId) ?? get(devActiveSessionId);
  return candidates.sort((a, b) => {
    if (a.id === activeId) return -1;
    if (b.id === activeId) return 1;
    return b.lastActivatedAt - a.lastActivatedAt;
  });
}

export function resolveDefaultTarget(targets: AgentTarget[]): AgentTarget | null {
  if (!targets || targets.length === 0) return null;
  if (targets.length === 1) return targets[0];

  const activeId = get(manualPromptTargetId) ?? get(activeSessionId) ?? get(devActiveSessionId);
  if (activeId !== null) {
    const matched = targets.find((t) => t.id === activeId);
    if (matched) return matched;
  }

  return targets[0];
}

const availableTargetIds = new Map<string, number>();

/** An agent can receive a new shared chat even when it has no open session. */
export function getPopupAgentTargets(): AgentTarget[] {
  const active = getActiveAgentTargets();
  const additional = getStructuredAgentEntries().filter((agent) =>
    agent.installed && canSendToSharedAgent(agent.command) && !active.some((target) => target.preset === agent.command))
    .map(({ command, name }) => {
      const id = availableTargetIds.get(command) ?? -1000000000 - availableTargetIds.size;
      availableTargetIds.set(command, id);
      return {
        id, sessionId: id, preset: command, name, displayName: name,
        isChatView: true, isDev: false, lastActivatedAt: 0, newChatOnly: true,
      };
    });
  return [...active, ...additional];
}

/** Convert base64 data URL to bytes array for Tauri invoke. */
export function dataUrlToBytes(dataUrl: string): number[] {
  try {
    const base64 = dataUrl.split(',')[1] || '';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return Array.from(bytes);
  } catch {
    return [];
  }
}

export type DispatchPromptOptions = {
  imageDataUrl?: string | null;
  imageName?: string | null;
};

export async function dispatchPromptToAgent(
  target: AgentTarget,
  promptText: string,
  options?: DispatchPromptOptions
): Promise<boolean> {
  const session = target.newChatOnly ? undefined
    : [...get(sessions), ...get(devSessions), ...get(allProjectSessions)].find((entry) =>
      entry.isRunning && !entry.hidden && entry.id === target.sessionId && entry.agentPreset === target.preset);
  const record = target.newChatOnly ? null : recordForPane(target.sessionId);
  const side = target.newChatOnly ? null : get(sideChats).list.find((chat) => chat.paneId === target.sessionId);
  if (!target.newChatOnly && !session && !record && !side) throw new Error('The selected agent is no longer available. Choose another agent.');
  const provider = structuredChatAgentFor(target.preset);
  const state = provider && !target.newChatOnly ? getStructuredChat(provider, target.sessionId) : null;
  const picks = target.newChatOnly ? {} : getSessionPicks(target.sessionId);
  const footer = session && provider === 'codex' && !state
    ? codexFooterModel(readTerminalScreen(target.sessionId, { maxLines: 12 }))
    : null;
  const model = picks.model ?? state?.model ?? record?.model ?? footer?.model;
  const effort = picks.effort ?? state?.effort ?? record?.effort ?? footer?.effort;
  const projectId = record?.standalone ? null : record?.projectId ?? session?.projectId ?? side?.projectId;
  const cwd = record?.cwd ?? (session ? getSessionRoot(target.sessionId) ?? session.cwd : null);
  const text = promptText.trim();
  const dataUrl = options?.imageDataUrl;
  const imageName = options?.imageName || `snapshot-${Date.now()}.png`;

  const images: string[] = [];
  if (dataUrl) {
    const bytes = dataUrlToBytes(dataUrl);
    if (!bytes.length) throw new Error('The screenshot could not be read.');
    images.push(await invoke<string>('save_pasted_image', { name: imageName, data: bytes }));
  }
  await sendToSharedAgentChat({
    command: target.preset, text, projectId, cwd, model, effort, images,
    standaloneWorkspaceId: record?.standaloneWorkspaceId,
  });
  return true;
}
