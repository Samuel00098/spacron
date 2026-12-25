/**
 * Main window's thin client for the separate Dash engine (`dash.html`).
 *
 * Keeps the title bar button and Settings > Computer agent in sync with the
 * engine, forwards theme/account/provider updates, and adopts chats handed over
 * by "Open chat".
 */
import { getElectronBridge } from '$lib/platform/bridge';
import { get } from '$lib/stores/storeCompat';
import { activeTheme } from '$lib/stores/theme';
import { accountsState } from '$lib/stores/agentAccounts';
import { customProviders } from '$lib/stores/customProviders';
import { computerAgentPicks } from './computer-agent';
import {
  appendConversationTurn,
  endConversationRecord,
  recordTranscription,
  startConversationRecord,
} from '$lib/stores/voiceHistory';
import {
  importHandedOverStructuredRecord,
  type StructuredHandoverBundle,
} from '$lib/services/structured-chat/session-store';
import type { SettingsTab } from '$lib/types/layout';
import {
  agentPillEnabled,
  agentPillShortcut,
  readAgentPillEnabled,
  resolvePillThemeColors,
  setToggleAgentPillHandler,
} from './agent-pill';
import { dashHost, type DashTranscriptionEntry } from './dash-host';

let initialized = false;
const convIds = new Map<string, string>();

interface DashHostRequestMessage {
  kind: 'openChat' | 'openSettings' | 'showError' | 'voiceHistory';
  payload: Record<string, unknown>;
}

function handleVoiceHistory(payload: Record<string, unknown>): void {
  const op = payload.op;
  if (op === 'transcription') {
    const entry = payload.entry as DashTranscriptionEntry | undefined;
    if (entry && typeof entry.text === 'string') recordTranscription(entry);
    return;
  }
  if (op === 'conv-start' && typeof payload.dashId === 'string') {
    const meta = (payload.meta ?? {}) as { engine?: string; model?: string; projectId?: string; projectName?: string };
    const mainId = startConversationRecord({
      engine: meta.engine || 'voice',
      model: meta.model,
      projectId: meta.projectId,
      projectName: meta.projectName,
    });
    if (mainId) convIds.set(payload.dashId, mainId);
    return;
  }
  if (op === 'conv-turn' && typeof payload.dashId === 'string') {
    const mainId = convIds.get(payload.dashId);
    const role = payload.role === 'user' || payload.role === 'assistant' ? payload.role : null;
    if (mainId && role && typeof payload.text === 'string') {
      appendConversationTurn(mainId, role, payload.text);
    }
    return;
  }
  if (op === 'conv-end' && typeof payload.dashId === 'string') {
    const mainId = convIds.get(payload.dashId) ?? null;
    convIds.delete(payload.dashId);
    endConversationRecord(mainId);
  }
}

function handleHostRequest(raw: unknown): void {
  const req = ((raw as { payload?: unknown } | null)?.payload ?? raw) as DashHostRequestMessage | null;
  if (!req || typeof req !== 'object' || !req.payload) return;
  if (req.kind === 'openChat') {
    const recordId = typeof req.payload.recordId === 'string' ? req.payload.recordId : '';
    const bundle = req.payload.bundle as StructuredHandoverBundle | undefined;
    if (bundle) importHandedOverStructuredRecord(bundle);
    if (recordId) dashHost.openChat(recordId);
  } else if (req.kind === 'openSettings' && typeof req.payload.tab === 'string') {
    dashHost.openSettings(req.payload.tab as SettingsTab);
  } else if (req.kind === 'showError' && typeof req.payload.message === 'string') {
    dashHost.showError(req.payload.message);
  } else if (req.kind === 'voiceHistory') {
    handleVoiceHistory(req.payload);
  }
}

export function initDashMainClient(): void {
  const bridge = getElectronBridge();
  if (initialized || !bridge?.dash) return;
  initialized = true;
  const dash = bridge.dash;

  setToggleAgentPillHandler(() => {
    void dash.toggle().catch((error) => {
      console.error('[dash] could not toggle pill:', error);
      dashHost.showError('The pill could not be shown. Close Spacron completely, then open it again.');
    });
  });

  bridge.listen('dash:state', (raw: unknown) => {
    const state = ((raw as { payload?: unknown } | null)?.payload ?? raw) as {
      enabled?: boolean;
      shortcut?: string | null;
    } | null;
    if (!state) return;
    if (typeof state.enabled === 'boolean' && get(agentPillEnabled) !== state.enabled) {
      agentPillEnabled.set(state.enabled);
    }
    if (state.shortcut === null || typeof state.shortcut === 'string') {
      agentPillShortcut.set(state.shortcut);
    }
  });

  bridge.listen('dash:host-request', handleHostRequest);

  activeTheme.subscribe((theme) => {
    dash.setTheme(resolvePillThemeColors(theme) ?? null);
  });

  let seenAccounts = false;
  accountsState.subscribe(() => {
    if (seenAccounts) dash.syncSettings('accounts');
    seenAccounts = true;
  });

  let seenProviders = false;
  customProviders.subscribe(() => {
    if (seenProviders) dash.syncSettings('custom-providers');
    seenProviders = true;
  });

  let seenChoice = false;
  computerAgentPicks.subscribe(() => {
    if (seenChoice) dash.syncSettings('choice');
    seenChoice = true;
  });

  // Attach to the main-process DashEngine: adopt its live state if already
  // running (e.g. after a main-window reload), otherwise start if saved enabled.
  void dash.attachMain().then((state) => {
    agentPillShortcut.set(state.shortcut ?? null);
    if (state.enabled || state.busy) {
      agentPillEnabled.set(state.enabled);
      return;
    }
    if (readAgentPillEnabled()) {
      void dash.setEnabled(true, false);
    } else {
      agentPillEnabled.set(false);
    }
  }).catch((error) => console.error('[dash] could not attach main window:', error));
}
