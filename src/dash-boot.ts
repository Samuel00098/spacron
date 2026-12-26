/**
 * Runtime bootstrap for the hidden Dash engine page (`dash.html`).
 *
 * Runs Dash's pill logic, structured chat sessions, dictation, and live voice
 * calls independently of Spacron's main window (docs/dash-process-plan.md).
 */
import { getElectronBridge } from '$lib/platform/bridge';
import { initApiKeyCache } from '$lib/services/ai-keychain';
import { refreshAccounts } from '$lib/stores/agentAccounts';
import { loadCustomProviders } from '$lib/stores/customProviders';
import { initComputerUseForDash } from '$lib/stores/computerUse';
import { startSessionStore } from '$lib/services/structured-chat/session-store';
import { getComputerAgentAccess } from '$lib/services/computer-agent-access';
import { computerAgentPicks } from '$lib/services/computer-agent';
import { createLiveVoiceController } from '$lib/services/live-voice-session';
import {
  agentPillEnabled,
  initAgentPill,
  pillAgentState,
  recoverDashAfterCrash,
  runPillTask,
  screenVoice,
  setExternalThemeColors,
} from '$lib/services/agent-pill';
import { dashHost } from '$lib/services/dash-host';
import { dashVoiceHistorySink, initDashEngineHost } from '$lib/services/dash-host-engine';

interface DashCommand {
  type: 'set-enabled' | 'set-theme' | 'sync-settings' | 'recover';
  enabled?: boolean;
  focus?: boolean;
  theme?: { bg: string; fg: string; accent?: string } | null;
  kind?: string;
}

/** The voice agent's `send_to_agent`: the picked agent does it, and the pill shows how it goes. */
async function handOff(text: string): Promise<string> {
  const started = runPillTask(text);
  started.catch(() => { /* shown in the pill */ });
  await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 1500))]);
  return 'Given to the agent. You will be told when it finishes; until then agent_status says what it is doing.';
}

const sendsFreely = () => getComputerAgentAccess().access === 'full-access';

export async function bootDashEngine(): Promise<void> {
  const bridge = getElectronBridge();
  const dash = bridge?.dash;
  if (!bridge || !dash) return;

  initDashEngineHost();
  initComputerUseForDash();
  startSessionStore();
  void initApiKeyCache();
  void loadCustomProviders();
  void refreshAccounts();

  // Headless Live Voice controller for the computer agent's calls.
  const voiceController = createLiveVoiceController({
    screen: true,
    historyContext: { projectName: 'Computer agent' },
    onSend: handOff,
    sendsFreely,
    onErrorToast: (message) => dashHost.showError(message),
    history: dashVoiceHistorySink,
  });
  const publishScreenVoice = () => screenVoice.set(voiceController.getScreenView());
  voiceController.subscribe(publishScreenVoice);
  publishScreenVoice();
  pillAgentState.subscribe((state) => voiceController.setAgentState(state));

  let bootstrapped = false;
  const queuedCommands: DashCommand[] = [];
  const applyCommand = (cmd: DashCommand) => {
    if (cmd.type === 'set-enabled') {
      agentPillEnabled.set(cmd.enabled === true);
      if (cmd.enabled === true && cmd.focus === true) bridge.pill?.focus?.();
    } else if (cmd.type === 'set-theme') {
      setExternalThemeColors(cmd.theme ?? null);
    } else if (cmd.type === 'sync-settings') {
      if (cmd.kind === 'accounts') void refreshAccounts();
      else if (cmd.kind === 'custom-providers') void loadCustomProviders();
      else if (cmd.kind === 'choice') computerAgentPicks.update((c) => c + 1);
    } else if (cmd.type === 'recover') {
      agentPillEnabled.set(true);
      recoverDashAfterCrash();
    }
  };

  bridge.listen('dash:command', (raw: unknown) => {
    const cmd = ((raw as { payload?: unknown } | null)?.payload ?? raw) as DashCommand | null;
    if (!cmd || typeof cmd !== 'object') return;
    if (!bootstrapped) {
      queuedCommands.push(cmd);
      return;
    }
    applyCommand(cmd);
  });

  // Adopt bootstrap state from the main process BEFORE initializing agent-pill;
  // initializing earlier reports stale localStorage state (enabled: false) back
  // to DashEngine and cancels the first click that launched this window.
  const bootstrap = await dash.ready();
  setExternalThemeColors(bootstrap.theme ?? null);
  agentPillEnabled.set(bootstrap.recover ? true : bootstrap.enabled);

  initAgentPill({
    onStateChange: (state) => dash.reportState(state),
  });

  if (bootstrap.recover) {
    recoverDashAfterCrash();
  } else if (bootstrap.enabled && bootstrap.focus) {
    bridge.pill?.focus?.();
  }

  bootstrapped = true;
  for (const cmd of queuedCommands.splice(0)) {
    applyCommand(cmd);
  }
}
