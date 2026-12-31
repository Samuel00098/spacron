import { GROQ_READ_ALOUD_VOICES, GEMINI_READ_ALOUD_VOICES } from '$lib/stores/readAloud';
import { useLocalSpeechModels } from '$lib/react/useLocalSpeechModels';
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback, type CSSProperties } from 'react';
import { useModalFocus } from '$lib/react/useModalFocus';
import packageJson from '../../../../package.json';
import { invoke } from '@tauri-apps/api/core';
import { customProviders, saveCustomProvider, deleteCustomProvider, type CustomProvider } from '$lib/stores/customProviders';
import { explainError, type ExplainedError } from '$lib/utils/explainError';
import { jevAgentUsage, type JevAgentUsage } from '$lib/stores/jevAgentTool';
import { tokenSaver } from '$lib/stores/tokenSaver';
import LongChatLimitControl from './LongChatLimitControl';
import { PanelSnow } from './HolidaySnow';
import { AUTO_COMPACT_LIMITS, AUTO_COMPACT_MAX_K, AUTO_COMPACT_MIN_K, autoCompactLimit, claudeAutoCompactLimit } from '$lib/services/token-limits';
import {
  READ_ALOUD_ENGINES, READ_ALOUD_MODELS, OPENAI_READ_ALOUD_VOICES, XAI_READ_ALOUD_VOICES,
  EDGE_READ_ALOUD_VOICES, KOKORO_READ_ALOUD_VOICES,
  ELEVENLABS_DEFAULT_VOICE, isLocalSpeechEngine, localSpeechUrl, type LocalSpeechEngine, readAloudSettings, readAloudModelFor, readAloudVoiceFor,
  type CloudReadAloudEngine, type ReadAloudEngine, type ReadAloudSettings,
} from '$lib/stores/readAloud';
import { previewReadAloud } from '$lib/services/read-aloud';
import { listen } from '@tauri-apps/api/event';
import {
  aiBaseUrlByProvider,
  aiCompletionModelByProvider,
  aiCompletionProvider,
  aiGhostTextEnabled,
  agentPreviewBrowser,
  showAgentBrowserCursor,
  agentBrowserAutoShow,
  computerUse,
  computerUseFullAccess,
  agentWorkspaceTrustOverrides,
  agentStatusHooksEnabled,
  agentAutoGenerateTitles,
  agentAutoUpdateOnIdle,
  backgroundAutoCompact,
  customAgentModels,
  agentCodexOwnServer,
  agentWarnCodexSharedServer,
  mcpServers,
  aiProvider,
  aiProviders,
  accentColor,
  appearance,
  autoSave,
  agentFailover,
  agentFailoverCrossProvider,
  agentFailoverSuccessor,
  agentFailoverCheckout,
  type AgentFailoverCheckout,
  agentFailoverHeadroomPercent,
  backgroundImageBlur,
  backgroundGlassOpacity,
  MIN_PANEL_OPACITY,
  uiVibrancy,
  uiContrast,
  backgroundImageEnabled,
  backgroundImageOpacity,
  closeBehavior,
  columnSelection,
  currentVoiceAiModel,
  currentVoiceInputModel,
  SHORTCUT_CATEGORY_ORDER,
  canonicalShortcutString,
  defaultShortcuts,
  enableLsp,
  findShortcutKeys,
  fontFamily,
  fontSize,
  formatEventToShortcut,
  formatOnSave,
  getDefaultShortcutKeys,
  getProviderBaseUrl,
  getProviderDef,
  getVoiceInputModelOptions,
  interfaceTransparency,
  isLocalProvider,
  keepSystemAwake,
  keepAwakeMode,
  matchShortcut,
  minimap,
  notificationsEnabled,
  awaySummaryEnabled,
  resetSettingsToDefault,
  shortcutActions,
  setProviderBaseUrl,
  setVoiceAiModel,
  setVoiceInputModel,
  showHidden,
  showSnapshotsTab,
  tabSize,
  terminalCursorStyle,
  terminalFontSize,
  terminalRenderer,
  terminalScrollback,
  terminalShell,
  uiZoom,
  uiFontSize,
  matchTerminalFont,
  userShortcuts,
  vimMode,
  voiceAiProvider,
  voiceInputProvider,
  voiceInputUsesModelTranscription,
  voiceRefinementEnabled,
  dictationVocabulary,
  smartVadEnabled,
  transcriptionAutoSend,
  announceAgentCompletions,
  speakAgentCompletions,
  autoSettleEnabled,
  autoSettleIdleMs,
  orchestratorCustomSkills,
  orchestratorDisabledSkills,
  jevProvider,
  jevAgentTool,
  wordWrap,
  sourceControlProvider,
  type AiModelOption,
  mediaGeneration,
  type AiProviderId,
  type KeyboardShortcut,
  type VoiceInputProviderId,
} from '$lib/stores/settings';
import {
  formatPairs,
  headersLostOnCodex,
  parseLines,
  parsePairs,
  serverKey,
  validateServer,
  type McpServer,
} from '$lib/services/mcp-servers';
import {
  catalogOAuthScopes,
  formatOAuthError,
  isNeedsOAuthClient,
  isQuietOAuthFailure,
  markServerSignedIn,
  mcpOAuthRevision,
  notifyMcpOAuthChanged,
  reconcileEditedServerOAuth,
  supportsOAuthSignIn,
} from '$lib/services/mcp-oauth';
import { ADD_CURSOR_GESTURE, COLUMN_SELECT_GESTURE } from '$lib/services/editor/multi-cursor';
import { openChangelogPage, openSitePage } from '$lib/services/changelog';
import { activeProjectId, resetAllApplicationState, projects, activeProject, recentWorkspaces } from '$lib/stores/workspace';
import type { Project } from '$lib/types/workspace';
import { allProjectSettings, getProjectConfig, updateProjectConfig, projectConfigFor, updateProjectConfigFor, DEFAULT_SOURCE_CONTROL_SETTINGS, autoDetectProjectIcon, projectIconFor, type ProjectSourceControlSettings } from '$lib/stores/projectSettings';
import { cleanupStaleWorktrees, sweepOrphanWorktrees } from '$lib/stores/orchestrator';
import { pruneWorktrees, sweepAgentBranches } from '$lib/services/orchestrator/worktree-manager';
import { globalWorkspaceCleanupRule, type WorkspaceCleanupRule } from '$lib/stores/settings';
import { loadLiveAgentProviderModels } from '$lib/services/live-agent-models';
import type { AgentProviderModel } from '$lib/services/agent-provider-catalogue';
import { BRAIN_SKILLS, MAX_CUSTOM_SKILL_CHARS, sanitizeCustomSkills, type CustomSkill } from '$lib/services/orchestrator/skills';
import { FIRM_RULE_USES, clearLearnedProfile, globalOrchestratorProfile, orchestratorProfile, removeProfileEntry } from '$lib/services/orchestrator/evolve';
import { clearProviderApiKey, listProviderModels, providerApiKeyExists, saveProviderApiKey } from '$lib/services/ai-keychain';
import LiveAgentVoice from '$lib/components/terminal/LiveAgentVoice';
import { getLiveVoiceSettings, liveVoicePresets, liveVoiceRequiresVoice, saveLiveVoiceSettings, type LiveVoiceSettings } from '$lib/services/live-voice-settings';
import { MEDIA_PROVIDERS, listMediaModels, type MediaGenerationSettings, type MediaKind, type MediaModel, type MediaProviderInfo } from '$lib/services/media-generation';
import { requestNotificationPermission, showToast } from '$lib/stores/notification';
import { ChatGptSignIn } from './ChatGptSignIn';
import { checkForUpdate, installUpdate, pendingUpdate, updateChecking, updateDownloading, updateProgress } from '$lib/stores/updater';
import { get } from '$lib/stores/storeCompat';
import { getElectronBridge } from '$lib/platform/bridge';
import { computerUseSupported } from '$lib/stores/computerUse';
import ComputerUseDetails from './ComputerUseDetails';
import SettingsDetailsToggle from './SettingsDetailsToggle';
import { McpCatalog } from './McpCatalog';
import { McpControls } from './McpControls';
import { McpDiscover } from './McpDiscover';
import { ServerIcon, SharedSkills } from './McpPlugins';
import { useStore } from '$lib/react/useStore';
import { isTauriRuntime } from '$lib/utils/tauri';
import { keepAwakeState } from '$lib/services/keep-awake';
import { AgentBrandMark } from './useAgentBrand';
import { ProviderBrandMark } from './providerBrands';
import AgentsPane from '$lib/components/agents/AgentsPane';
import VoiceHistoryPanel from './VoiceHistoryPanel';
import UsageStatsPane from '$lib/components/stats/UsageStatsPane';
import OperationsSettingsPane from '$lib/components/shared/OperationsSettingsPane';
import AgentAccountsSection from '$lib/components/shared/AgentAccountsSection';
import {
  customAgents,
  addCustomAgent,
  updateCustomAgent,
  deleteCustomAgent,
  removedPresetAgents,
} from '$lib/stores/customAgents';
import {
  acpRegistryEnabled,
  acpDisabledCommands,
  acpExplicitCommands,
  acpCommandOverrides,
  discoveredAcpCommands,
  setAcpCommandEnabled,
  setAcpCommandOverride,
} from '$lib/stores/acpRegistry';
import { getAgentRoster } from '$lib/stores/runs';
import { canDeclareTurnEnd } from '$lib/services/orchestrator/agent-failover';
import { refreshUsage, usageState } from '$lib/stores/usage';
import { favouriteAgentCommands, toggleFavouriteAgent } from '$lib/stores/agentFavourites';
import { agentUpdates, checkAgentUpdates, installAgentUpdate } from '$lib/stores/agentUpdates';
import {
  addCustomAgentModel,
  normalizeCustomModelSlug,
  removeCustomAgentModel,
} from '$lib/services/custom-agent-models';
import { refreshAllLiveAgentProviderModels } from '$lib/services/live-agent-models';
import { STRUCTURED_AGENT_DEFS } from '$lib/services/structured-chat/agent-catalog';
import { getAntigravityRuntimeStatus, installAntigravityRuntime, syncAntigravityLauncher, type AntigravityRuntimeStatus } from '$lib/services/antigravity-runtime';
import { structuredChatAgentFor } from '$lib/services/structured-chat/panes';
import { builtinAcpLauncher } from '$lib/services/acp-launchers';
import { commandForAcpDistribution, fetchAcpRegistry, type AcpRegistryAgent } from '$lib/services/acp-registry';
import { agentBinaryStatus, agentBinaryInstall, type AgentBinaryStatus } from '$lib/services/agent-binary';
import { activeTheme } from '$lib/stores/theme';
import { chooseBackgroundImage, removeBackgroundImage, backgroundImagePresent, backgroundImageAssetUrl } from '$lib/stores/background';
import { getAvailableShells, type ShellInfo } from '$lib/services/pty-bridge';
import {
  detectRulesFileSupport,
  type RulesFileDetection,
} from '$lib/services/orchestrator/agent-rules-file';
import Dropdown, { type DropdownOption } from '$lib/components/shared/Dropdown.tsx';
import ChatSettingsPane from './ChatSettingsPane';
import ComputerAgentSettingsPane from './ComputerAgentSettingsPane';
import BrowserSettingsSection from './BrowserSettingsSection';
import ProjectSettingsSection from './ProjectSettingsSection';
import WorkspaceCleanupSection from './WorkspaceCleanupSection';
import ConnectionsSettings from './ConnectionsSettings';
import AutomationSettingsSection from './AutomationSettingsSection';
import BotSettingsSection from './BotSettingsSection';
import { ProjectIconBadge } from '$lib/components/shared/ProjectIcons';
import { normalizeProjectPath } from '$lib/components/workspace/projectListPrefs';
import { useGithubSignIn } from '$lib/react/useGithubSignIn';
import { useSourceControlSignIn } from '$lib/react/useSourceControlSignIn';
import {
  type SourceControlIdentity,
  SOURCE_CONTROL_PROVIDERS,
} from '$lib/services/source-control';
import './SettingsModal.css';

import { useLayoutStore } from '$lib/stores/zustand/layout';
import type { SettingsTab } from '$lib/types/layout';
import LinearSettings from './LinearSettings';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import { chatSnapshotSettings } from '$lib/stores/chatViewSettings';

// Every app action a custom shortcut can be bound to.
const assignableActions = shortcutActions;
const actionOptions: DropdownOption[] = assignableActions.map((a) => ({
  value: a.id,
  label: a.label,
  sublabel: a.category,
}));

type SettingsModalProps = {
  active: boolean;
  onclose: () => void;
};

/**
 * Settings > Agents > ACP Registry and Managed installs, and the "speaks ACP"
 * checkbox on the add form, are hidden while there is no Chat mode to use ACP agents in.
 * Hidden, not removed: the stored settings still apply, and flipping this
 * brings the section back unchanged.
 */
const SHOW_ACP_REGISTRY_SECTION = false;

/**
 * Settings > Agents > Running out of usage (orchestrator pre-limit handover)
 * and Long-running work (auto-settling idle Chat threads) are hidden for the
 * same reason: there is no Chat mode for them to act on.
 */
const SHOW_CHAT_THREAD_SETTINGS = false;

type Tab = SettingsTab | 'voice-history';

const tabs: { id: Tab; label: string }[] = [
  { id: 'project', label: 'Project' },
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'browser', label: 'Browser' },
  { id: 'models', label: 'AI Providers' },
  { id: 'voice-history', label: 'Voice history' },
  { id: 'voice', label: 'Voice' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'agents', label: 'Agents' },
  { id: 'computer-agent', label: 'Computer agent' },
  { id: 'chat', label: 'Chat' },
  { id: 'source-control', label: 'Source Control' },
  { id: 'orchestrator', label: 'Orchestrator' },
  { id: 'mcp', label: 'MCP & plugins' },
  { id: 'stats', label: 'Usage' },
  { id: 'operations', label: 'Operations' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'automations', label: 'Automations' },
  { id: 'bots', label: 'Bots' },
  { id: 'environments', label: 'Environments & access' },
  { id: 'cleanup', label: 'Workspace Cleanup' },
  { id: 'about', label: 'About' },
];

/** Access, keys and tool servers: computer use may open these pages but not change them (docs/computer-use.md). */
const userOnlyTabs = new Set<Tab>(['computer-agent', 'agents', 'models', 'mcp', 'environments']);

const settingsNavGroups: { label: string; tabs: Tab[] }[] = [
  { label: 'General', tabs: ['general', 'appearance', 'shortcuts', 'stats'] },
  { label: 'Workspace', tabs: ['browser', 'chat', 'terminal'] },
  { label: 'Voice', tabs: ['voice', 'voice-history'] },
  // Orchestrator stays hidden while Chat mode is unavailable.
  { label: 'Agents', tabs: ['agents', 'computer-agent'] },
  { label: 'Automations & bots', tabs: ['automations', 'bots'] },
  { label: 'Connections', tabs: ['models', 'mcp', 'source-control', 'environments'] },
  { label: 'Workspace tools', tabs: ['operations', 'cleanup'] },
  { label: 'Projects', tabs: ['project'] },
  { label: 'More', tabs: ['about'] },
];

const settingsTabIconPaths: Record<Tab, string> = {
  project: 'M3 7v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-6l-2-2H5a2 2 0 0 0-2 2Z',
  general: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M8 14v6',
  appearance: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.5-3.3 1.5 1.5 0 0 1 1.1-2.5H18a3 3 0 0 0 3-3c0-5.1-4-9.2-9-9.2Z M7.5 10h.01M10 7h.01M15 7.5h.01',
  browser: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 0a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10ZM2 12h20',
  models: 'M12 3 3 8l9 5 9-5-9-5ZM3 12l9 5 9-5M3 16l9 5 9-5',
  'voice-history': 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  voice: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM5 11a7 7 0 0 0 14 0M12 18v4M8 22h8',
  terminal: 'm5 7 5 5-5 5M13 17h6',
  agents: 'M8 7V5a4 4 0 0 1 8 0v2M5 7h14a2 2 0 0 1 2 2v10H3V9a2 2 0 0 1 2-2ZM8 12h.01M16 12h.01M9 16h6',
  'computer-agent': 'M21 10V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h5M7 21h4M13 11l8 3.2-3.5 1.3L16 19Z',
  chat: 'M4 4h16v13H9l-5 4V4Z M8 9h8M8 13h5',
  'source-control': 'M7 5v14M7 8c0 4 10 0 10 5v6M17 5v2M7 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM17 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM17 17a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  orchestrator: 'M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1M12 8l2.5 5.5L9 11l3-3Z',
  mcp: 'M8 7V4M16 7V4M5 7h14v6a7 7 0 0 1-14 0V7ZM12 20v2M9 4h.01M15 4h.01',
  stats: 'M4 19V5M4 19h16M8 15l3-4 3 2 5-7',
  operations: 'M4 6h16M4 12h16M4 18h10M17 15l2 2 4-4',
  shortcuts: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12H3V6ZM7 8h.01M11 8h.01M15 8h.01M7 12h.01M11 12h.01M15 12h.01M8 16h8',
  automations: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18Z M12 7v5l3 2',
  bots: 'M7 8h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3Z M12 4v4 M9 14h.01 M15 14h.01',
  environments: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM4 15a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4ZM8 7h.01M8 17h.01',
  cleanup: 'M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
  about: 'M12 11v6M12 7h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
};

type SettingsSearchEntry = {
  id: string;
  tab: Tab;
  section: string;
  label: string;
  keywords?: string;
  target?: 'row' | 'section' | 'page';
};

const settingsSearchEntries: SettingsSearchEntry[] = [
  ...settingsNavGroups.flatMap(group => group.tabs.map(tab => ({
    id: 'page-' + tab,
    tab,
    section: group.label,
    label: tabs.find(item => item.id === tab)!.label,
    target: 'page' as const,
  }))),
  { id: 'operations-timemachine', tab: 'operations', section: 'Time Machine', label: 'Time Machine snapshots', keywords: 'snapshot restore local version history rollback', target: 'section' },
  { id: 'operations-project-map', tab: 'operations', section: 'Project Map', label: 'Project Map', keywords: 'project map imports dependencies index explanation local', target: 'section' },
  { id: 'operations-saved-tests', tab: 'operations', section: 'Saved Tests', label: 'Saved Tests', keywords: 'saved tests replay recording local bug', target: 'section' },
  { id: 'operations-arena', tab: 'operations', section: 'Agent Arena', label: 'Agent Arena and exploratory runs', keywords: 'agent arena competing agents exploratory paid confirmation', target: 'section' },
  { id: 'operations-deployment', tab: 'operations', section: 'Deployment Center', label: 'Deployment Center', keywords: 'deploy vercel netlify cloudflare production hook token', target: 'section' },
  { id: 'operations-marketplace', tab: 'operations', section: 'Integrations Marketplace', label: 'Integrations Marketplace', keywords: 'marketplace integrations packages registry npm', target: 'section' },
  { id: 'automations-schedule', tab: 'automations', section: 'Scheduling', label: 'Run automations on schedule', keywords: 'automation schedule cron pause timer recurring' },
  { id: 'automations-notify', tab: 'automations', section: 'Results', label: 'Notify when a run finishes', keywords: 'automation result notification alert toast' },
  { id: 'automations-list', tab: 'automations', section: 'All automations', label: 'All automations', keywords: 'automation list pause delete run', target: 'section' },
  { id: 'bots-schedule', tab: 'bots', section: 'Scheduling', label: 'Run bots on schedule', keywords: 'bot bots schedule pause background' },
  { id: 'bots-limit', tab: 'bots', section: 'Scheduling', label: 'Stop a run after', keywords: 'bot timeout limit cost budget stop' },
  { id: 'bots-access', tab: 'bots', section: 'Permissions and tools', label: 'New bots start with', keywords: 'bot permission access files sandbox' },
  { id: 'bots-mcp', tab: 'bots', section: 'Permissions and tools', label: 'Spacron tools for bots on this PC', keywords: 'bot mcp spacron tools connectors' },
  { id: 'bots-chat-apps', tab: 'bots', section: 'Chat apps', label: 'Discord, Slack and Telegram', keywords: 'bot discord slack telegram message channel connect chat apps', target: 'section' },
  { id: 'bots-notify', tab: 'bots', section: 'Results', label: 'Notify when a run finishes', keywords: 'bot notification result alert' },
  { id: 'connections-environments', tab: 'environments', section: 'Environments', label: 'Environments and remote servers', keywords: 'environments local remote vps server ssh tailscale connect workspace', target: 'section' },
  { id: 'phone-link', tab: 'environments', section: 'Sharing & access', label: 'Allow phones to connect', keywords: 'phone mobile companion sharing access pair qr tailscale tls' },
  { id: 'connections-devices', tab: 'environments', section: 'Authorized devices', label: 'Authorized devices', keywords: 'phone paired devices clients revoke alerts quiet hours', target: 'section' },
  { id: 'cleanup-rules', tab: 'cleanup', section: 'Workspace Cleanup', label: 'Automatic cleanup', keywords: 'worktree prune sweep delete merged' },
  { id: 'cleanup-manual', tab: 'cleanup', section: 'Workspace Cleanup', label: 'Manual cleanup', keywords: 'review delete workspaces' },
  { id: 'editor-font-size', tab: 'general', section: 'Editor', label: 'Font size', keywords: 'editor text code' },
  { id: 'editor-font-family', tab: 'general', section: 'Editor', label: 'Font family', keywords: 'editor terminal typeface' },
  { id: 'tab-size', tab: 'general', section: 'Editor', label: 'Tab size', keywords: 'spaces indentation' },
  { id: 'word-wrap', tab: 'general', section: 'Editor', label: 'Word wrap' },
  { id: 'format-on-save', tab: 'general', section: 'Editor', label: 'Format on save' },
  { id: 'auto-save', tab: 'general', section: 'Editor', label: 'Auto save', keywords: 'automatic save' },
  { id: 'language-server', tab: 'general', section: 'Editor', label: 'Language server', keywords: 'lsp' },
  { id: 'minimap', tab: 'general', section: 'Editor', label: 'Minimap' },
  { id: 'vim-mode', tab: 'general', section: 'Editor', label: 'Vim mode' },
  { id: 'hidden-files', tab: 'general', section: 'Workspace', label: 'Show hidden files', keywords: 'dot files explorer' },
  { id: 'snapshots', tab: 'general', section: 'Workspace', label: 'Show Workspace Snapshots', keywords: 'sidebar history' },
  { id: 'notifications', tab: 'general', section: 'Workspace', label: 'Notifications', keywords: 'alerts agents' },
  { id: 'away-summary', tab: 'general', section: 'Workspace', label: 'While you were away', keywords: 'summary finished failed agents return back' },
  { id: 'appearance-mode', tab: 'appearance', section: 'Visual style', label: 'Mode', keywords: 'light dark system theme appearance', target: 'section' },
  { id: 'ui-zoom', tab: 'appearance', section: 'Appearance', label: 'UI zoom', keywords: 'scale size interface' },
  { id: 'ui-font-size', tab: 'appearance', section: 'Appearance', label: 'UI font size', keywords: 'application text size' },
  { id: 'accent-color', tab: 'appearance', section: 'Appearance', label: 'Accent color', keywords: 'colour highlight brand' },
  { id: 'ui-vibrancy', tab: 'appearance', section: 'Colour', label: 'Vibrancy', keywords: 'saturation color colour vivid pop' },
  { id: 'ui-contrast', tab: 'appearance', section: 'Colour', label: 'Contrast', keywords: 'color colour sharp readability' },
  { id: 'custom-background', tab: 'appearance', section: 'Background', label: 'Custom background', keywords: 'wallpaper image' },
  { id: 'background-blur', tab: 'appearance', section: 'Background', label: 'Blur', keywords: 'wallpaper image' },
  { id: 'browser-search-engine', tab: 'browser', section: 'Search', label: 'Search engine', keywords: 'browser address bar google bing duckduckgo brave' },
  { id: 'browser-port', tab: 'browser', section: 'Dev server & Connection', label: 'Default port', keywords: 'preview port localhost server web' },
  { id: 'browser-host', tab: 'browser', section: 'Dev server & Connection', label: 'Preferred local host', keywords: 'preview localhost 127.0.0.1 ip' },
  { id: 'browser-theme', tab: 'browser', section: 'Appearance & Themes', label: 'Browser color scheme', keywords: 'preview theme dark light color scheme' },
  { id: 'browser-viewport', tab: 'browser', section: 'Appearance & Themes', label: 'Default device viewport', keywords: 'preview mobile responsive iphone ipad desktop' },
  { id: 'browser-design-mode', tab: 'browser', section: 'Design Mode', label: 'Design Mode', keywords: 'design mode element inspect screenshot prompt agent visual' },
  { id: 'browser-routing', tab: 'browser', section: 'Link routing & Tabs', label: 'Open web links in', keywords: 'preview open external browser links tabs' },
  { id: 'browser-cache', tab: 'browser', section: 'Data, Cache & History', label: 'Preview cookies & cache', keywords: 'preview cookies cache history clear' },
  { id: 'agent-accounts', tab: 'models', section: 'Accounts', label: 'Accounts', keywords: 'account sign in login switch claude codex email add remove', target: 'section' },
  { id: 'ai-provider', tab: 'models', section: 'API keys', label: 'Provider', keywords: 'ai model service connection' },
  { id: 'ai-api-key', tab: 'models', section: 'API keys', label: 'API key', keywords: 'token secret credentials subscription', target: 'section' },
  { id: 'ghost-text', tab: 'models', section: 'Inline completion', label: 'Ghost text', keywords: 'inline completion suggestions' },
  { id: 'media-generation', tab: 'models', section: 'Image & video generation', label: 'Image & video generation', keywords: 'image video picture generate fal replicate veo sora dalle', target: 'section' },
  { id: 'jev', tab: 'models', section: 'Jev decisions', label: 'Jev decisions', keywords: 'jev typesafe openrouter vercel gateway decisions classifier system one fast routing', target: 'section' },
  { id: 'custom-providers', tab: 'models', section: 'Custom providers', label: 'Custom providers', keywords: 'custom openai compatible provider api key base url proxy litellm', target: 'section' },
  { id: 'local-speech-models', tab: 'models', section: 'Local Speech-to-Text (STT)', label: 'Local Speech-to-Text', keywords: 'offline private voice dictation', target: 'section' },
  { id: 'voice-input', tab: 'voice', section: 'Voice input', label: 'Voice input', keywords: 'speech transcription dictation', target: 'section' },
  { id: 'smart-voice-detection', tab: 'voice', section: 'Voice input', label: 'Smart voice detection', keywords: 'vad speaking silence' },
  { id: 'voice-refinement', tab: 'voice', section: 'Voice refinement', label: 'Voice refinement', keywords: 'transcript cleanup' },
  { id: 'read-aloud', tab: 'voice', section: 'Read aloud', label: 'Read aloud', keywords: 'agent completion voice tts text to speech edge microsoft kokoro local offline elevenlabs openai minimax openrouter grok', target: 'section' },
  { id: 'conversation-engine', tab: 'voice', section: 'Live Voice', label: 'Live Voice', keywords: 'realtime voice assistant provider model test', target: 'section' },
  { id: 'terminal-font-size', tab: 'terminal', section: 'Appearance', label: 'Font size', keywords: 'terminal text' },
  { id: 'terminal-cursor', tab: 'terminal', section: 'Appearance', label: 'Cursor', keywords: 'terminal caret' },
  { id: 'terminal-renderer', tab: 'terminal', section: 'Appearance', label: 'Renderer', keywords: 'terminal webgl canvas dom' },
  { id: 'terminal-scrollback', tab: 'terminal', section: 'Appearance', label: 'Scrollback', keywords: 'terminal history lines' },
  { id: 'default-shell', tab: 'terminal', section: 'Default shell', label: 'Default shell', keywords: 'terminal command prompt', target: 'section' },
  ...(SHOW_CHAT_THREAD_SETTINGS
    ? [{ id: 'agent-handoff-options', tab: 'agents' as const, section: 'Running out of usage', label: 'Handoff options', keywords: 'handover failover quota threshold 5% continue agent main isolated worktree', target: 'section' as const }]
    : []),
  { id: 'stay-awake', tab: 'agents', section: 'Power', label: 'Stay awake while agents work', keywords: 'sleep idle power' },
  { id: 'agent-status-hooks', tab: 'agents', section: 'Local Windows', label: 'Agent status hooks', keywords: 'claude turn status working waiting done' },
  { id: 'auto-agent-titles', tab: 'agents', section: 'Local Windows', label: 'Auto-generate agent titles', keywords: 'first prompt rename tab title' },
  { id: 'codex-own-server', tab: 'agents', section: 'Codex', label: 'Run each Codex terminal on its own server', keywords: 'daemon shared app-server console windows isolate' },
  { id: 'codex-shared-server-warning', tab: 'agents', section: 'Codex', label: 'Warn when a Codex tab shares a server', keywords: 'daemon app-server console windows warning' },
  { id: 'browser-tools', tab: 'agents', section: 'Browser', label: 'Browser tools', keywords: 'web agent' },
  { id: 'agent-browser-auto-show', tab: 'agents', section: 'Browser', label: 'Show browser in right sidebar', keywords: 'browser sidebar background hidden agent watch auto snap' },
  { id: 'orchestrator-skills', tab: 'orchestrator', section: 'Built-in skills', label: 'Built-in skills', keywords: 'orchestrator assistant security engineering debugging review git' },
  { id: 'orchestrator-custom-skills', tab: 'orchestrator', section: 'Your skills', label: 'Add a skill', keywords: 'orchestrator custom instructions playbook prompt' },
  { id: 'orchestrator-learned', tab: 'orchestrator', section: 'What it has learned', label: 'What it has learned', keywords: 'orchestrator memory profile preferences forget' },
  { id: 'computer-agent-agent', tab: 'computer-agent', section: 'Who does the work', label: 'Agent', keywords: 'experimental beta computer agent pill model claude codex skydive' },
  { id: 'computer-agent-risky', tab: 'computer-agent', section: 'Who does the work', label: 'Ask before risky actions', keywords: 'experimental beta computer agent allow confirm permission send buy delete' },
  { id: 'computer-agent-name', tab: 'computer-agent', section: 'Who does the work', label: 'Name', keywords: 'experimental beta computer agent name rename call dash' },
  { id: 'computer-agent-pill', tab: 'computer-agent', section: 'The pill', label: 'Show the pill', keywords: 'experimental beta computer agent top of screen shortcut speak type' },
  { id: 'computer-agent-voice', tab: 'computer-agent', section: 'Voice agent', label: 'Voice provider', keywords: 'experimental beta computer agent voice model gemini openai xai live talk screen' },
  { id: 'coding-cli-agents', tab: 'agents', section: 'Coding CLI agents', label: 'Coding CLI agents', keywords: 'custom agent command' },
  { id: 'chat-font', tab: 'chat', section: 'Appearance', label: 'Font family', keywords: 'chat typeface typography terminal' },
  { id: 'chat-text-size', tab: 'chat', section: 'Appearance', label: 'Text size', keywords: 'chat font size bigger smaller' },
  { id: 'chat-code-size', tab: 'chat', section: 'Appearance', label: 'Code text size', keywords: 'chat code block inline monospace' },
  { id: 'settled-page-size', tab: 'chat', section: 'Chat history', label: 'Settled chats per page', keywords: 'settled history show more batch size' },
  { id: 'chat-retention', tab: 'chat', section: 'Chat history', label: 'Delete old project chats', keywords: 'chat history retention delete expire days cleanup storage' },
  { id: 'standalone-chat-access', tab: 'chat', section: 'No-project chat', label: 'No-project chat access', keywords: 'standalone no project approval ask auto full permissions' },
  { id: 'delete-old-standalone-chats', tab: 'chat', section: 'Chat history', label: 'Delete old no-project chats', keywords: 'standalone no project retention expire history cleanup' },
  { id: 'chat-snooze-presets', tab: 'chat', section: 'Scheduling', label: 'Custom snooze presets', keywords: 'chat schedule snooze custom presets quick minutes hours days' },
  { id: 'chat-snooze-morning', tab: 'chat', section: 'Scheduling', label: 'Morning time', keywords: 'chat schedule snooze tomorrow next week later remind' },
  { id: 'chat-snooze-evening', tab: 'chat', section: 'Scheduling', label: 'Evening time', keywords: 'chat schedule snooze this evening later remind' },
  { id: 'chat-snooze-weekday', tab: 'chat', section: 'Scheduling', label: 'Next week starts on', keywords: 'chat schedule snooze monday weekday' },
  { id: 'chat-snooze-list', tab: 'chat', section: 'Scheduling', label: 'Scheduled chats', keywords: 'chat snoozed waiting wake bring back' },
  { id: 'chat-auto-settle', tab: 'chat', section: 'Auto-settle', label: 'Auto-settle idle threads', keywords: 'chat thread threads auto settle automatic idle timeout' },
  { id: 'chat-auto-settle-time', tab: 'chat', section: 'Auto-settle', label: 'Settle after', keywords: 'chat thread threads auto settle custom time duration minutes hours days' },
  { id: 'chat-scroll-on-send', tab: 'chat', section: 'Behavior', label: 'Scroll to latest when sending', keywords: 'chat scroll position follow' },
  { id: 'chat-spellcheck', tab: 'chat', section: 'Behavior', label: 'Spellcheck and autocorrect', keywords: 'chat spelling message box' },
  { id: 'chat-inline-visuals', tab: 'chat', section: 'Turn activity', label: 'Inline visuals', keywords: 'chat charts diagrams mockups html' },
  { id: 'chat-saved-prompts', tab: 'chat', section: 'Saved prompts', label: 'New prompt', keywords: 'chat saved prompts template snippet slash reuse message' },
  { id: 'chat-queue', tab: 'chat', section: 'Behavior', label: 'Queue follow-ups', keywords: 'chat queue busy steer send later' },
  { id: 'chat-mark-new', tab: 'chat', section: 'Behavior', label: 'Mark new messages when returning to a chat', keywords: 'chat unread new line' },
  { id: 'chat-timestamps', tab: 'chat', section: 'Behavior', label: 'Show timestamps', keywords: 'chat time clock message' },
  { id: 'chat-workspace', tab: 'chat', section: 'Behavior', label: 'Show worktree and branch', keywords: 'chat worktree branch main master checkout composer' },
  { id: 'chat-suggested', tab: 'chat', section: 'Behavior', label: 'Suggested prompts', keywords: 'chat starters empty' },
  { id: 'chat-diffs', tab: 'chat', section: 'Turn activity', label: 'Turn diffs', keywords: 'chat diff changes files edited' },
  { id: 'chat-prs', tab: 'chat', section: 'Turn activity', label: 'Opened pull requests', keywords: 'chat pr github ci checks' },
  { id: 'chat-links', tab: 'chat', section: 'Behavior', label: 'Link previews', keywords: 'chat links cards url' },
  { id: 'chat-usage-continue', tab: 'chat', section: 'Behavior', label: 'Continue when a usage limit resets', keywords: 'chat usage limit reset auto continue' },
  { id: 'chat-usage-account', tab: 'chat', section: 'Behavior', label: 'Switch account when a usage limit is reached', keywords: 'chat usage limit account switch failover' },
  { id: 'chat-match-terminal', tab: 'chat', section: 'Appearance', label: 'Match terminal interface', keywords: 'chat terminal font colours colors theme' },
  { id: 'chat-contrast', tab: 'chat', section: 'Appearance', label: 'Contrast', keywords: 'chat brightness softer sharper text' },
  { id: 'chat-ci', tab: 'chat', section: 'Turn activity', label: 'CI result lines', keywords: 'chat ci checks github actions pull request' },
  { id: 'chat-permissions', tab: 'chat', section: 'Behavior', label: 'Permissions for new chats', keywords: 'chat permission full access approval' },
  { id: 'source-control-github', tab: 'source-control', section: 'Source control provider', label: 'Source control', keywords: 'git github provider clone publish' },
  { id: 'source-control-signin', tab: 'source-control', section: 'GitHub sign-in', label: 'GitHub sign-in', keywords: 'github sign in oauth gh cli personal access token' },
  { id: 'linear-task-provider', tab: 'source-control', section: 'Task providers', label: 'Linear', keywords: 'task providers issue tracker team project personal api key', target: 'section' },
  { id: 'mcp-controls', tab: 'mcp', section: 'On and off', label: 'Turn MCP servers on or off', keywords: 'mcp disable enable per project memory blender unreal' },
  { id: 'mcp-builtin', tab: 'mcp', section: 'Built in', label: 'Built-in servers', keywords: 'mcp spacron playwright browser tools' },
  { id: 'mcp-catalog', tab: 'mcp', section: 'Plugins', label: 'Plugins', keywords: 'mcp catalog plugins marketplace install github notion linear figma supabase stripe vercel sentry' },
  { id: 'mcp-skills', tab: 'mcp', section: 'Skills', label: 'Install or import agent skills', keywords: 'skill SKILL.md install built-in import add folder agents' },
  { id: 'mcp-new', tab: 'mcp', section: 'New servers', label: 'Discover new MCP servers', keywords: 'mcp registry discover daily new categories' },
  { id: 'mcp-servers', tab: 'mcp', section: 'Your servers', label: 'Add an MCP server', keywords: 'mcp model context protocol remote hosted stdio integration linear notion github' },
  { id: 'usage-stats', tab: 'stats', section: 'Usage', label: 'Usage', keywords: 'model tokens spending statistics cost', target: 'section' },
  { id: 'keyboard-shortcuts', tab: 'shortcuts', section: 'Keyboard shortcuts', label: 'Keyboard shortcuts', keywords: 'hotkeys keymap', target: 'section' },
  { id: 'custom-shortcuts', tab: 'shortcuts', section: 'Add custom navigation shortcut', label: 'Add custom navigation shortcut', keywords: 'hotkeys commands', target: 'section' },
  { id: 'version', tab: 'about', section: 'App', label: 'Version', keywords: 'release changelog update about', target: 'row' },
  { id: 'about-changelog', tab: 'about', section: 'App', label: 'Changelog', keywords: 'release notes history changes about', target: 'row' },
  { id: 'about-mobile', tab: 'about', section: 'App', label: 'Mobile app', keywords: 'phone android ios companion pair about', target: 'row' },
  { id: 'about-privacy', tab: 'about', section: 'Legal', label: 'Privacy policy', keywords: 'legal data privacy about', target: 'row' },
  { id: 'about-terms', tab: 'about', section: 'Legal', label: 'Terms of service', keywords: 'legal terms about', target: 'row' },
  { id: 'about-license', tab: 'about', section: 'Legal', label: 'Open source license', keywords: 'legal mit license notices about', target: 'row' },
  { id: 'factory-reset', tab: 'about', section: 'Maintenance', label: 'Factory reset', keywords: 'erase restore defaults', target: 'row' },
];

function settingsSearchKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '-');
}

function isImageUrl(val: string | null | undefined): boolean {
  if (!val) return false;
  return val.startsWith('http://') || val.startsWith('https://') || val.startsWith('data:') || val.startsWith('asset:');
}

const voiceInputProviders: { id: VoiceInputProviderId; label: string }[] = [
  { id: 'groq', label: 'Groq (Fast Whisper)' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'google', label: 'Google Gemini' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'vercel', label: 'Vercel AI Gateway' },
  { id: 'fish', label: 'Fish Audio' },
  { id: 'local', label: 'Local Offline (Whisper/Parakeet)' },
  { id: 'ollama', label: 'Ollama' },
  { id: 'lmstudio', label: 'LM Studio' },
  { id: 'webspeech', label: 'System speech' },
];

const accentPresets = [
  { value: '#000000', label: 'Graphite' },
  { value: '#2563eb', label: 'Blue' },
  { value: '#7c3aed', label: 'Violet' },
  { value: '#0f766e', label: 'Teal' },
  { value: '#c2410c', label: 'Orange' },
  { value: '#be123c', label: 'Rose' },
];

function classNames(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(' ');
}

/** Brand mark for an AI provider id, used in every provider/model select. */
function providerIcon(id: string) {
  const def = aiProviders.find((item) => item.id === id);
  return <ProviderBrandMark id={id} label={def?.label ?? id} />;
}

function GithubBrandIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
    </svg>
  );
}

function GitlabBrandIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M23.6 9.58 22.3.96a.6.6 0 0 0-1.08-.2l-2.73 6.94H5.51L2.78.76a.6.6 0 0 0-1.08.2L.4 9.58a1.2 1.2 0 0 0 .44 1.35L12 23.33l11.16-12.4a1.2 1.2 0 0 0 .44-1.35Z" />
    </svg>
  );
}

function BitbucketBrandIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M2.66 3h18.68a.9.9 0 0 1 .89 1.03l-2.75 16.36a1.2 1.2 0 0 1-1.18 1H5.7a1.2 1.2 0 0 1-1.18-1L1.77 4.03A.9.9 0 0 1 2.66 3Zm11.83 11.53H9.51l-.78 4.6h6.54l.78-4.6Z" />
    </svg>
  );
}

function GitBrandIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <circle cx="18" cy="6" r="3" />
      <path d="M6 9v12M18 9a9 9 0 0 1-9 9" />
    </svg>
  );
}

/** Open provider and help pages in the app browser. */
function openExternalUrl(url: string) {
  void openUrlInPreviewPanel(url);
}

/** Human-readable byte size, e.g. 654311424 -> "624 MB". */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={classNames('settings-toggle', checked && 'active')}
      disabled={disabled}
      style={disabled ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
      onClick={() => onChange(!checked)}
      aria-label={label}
      aria-pressed={checked}
    >
      <span />
    </button>
  );
}

function StyledSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  showSearch = false,
  renderIcon,
}: {
  value: T;
  options: { id: T; label: string; disabled?: boolean; disabledReason?: string }[];
  onChange: (value: T) => void;
  ariaLabel: string;
  showSearch?: boolean;
  renderIcon?: (id: T) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});
  const [searchQuery, setSearchQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectedLabel = options.find((o) => o.id === value)?.label ?? value;

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) {
      setSearchQuery('');
    } else {
      searchRef.current?.focus({ preventScroll: true });
    }
  }, [open]);

  // Measure available space when opening. CSS keeps the menu attached while scrolling.
  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const viewport = trigger?.closest('.settings-panel') ?? trigger?.closest('.settings-modal');
    if (!trigger || !viewport) return;

    const bounds = viewport.getBoundingClientRect();
    const topbar = viewport.querySelector(':scope > .settings-topbar')?.getBoundingClientRect();
    const rect = trigger.getBoundingClientRect();
    const spaceBelow = bounds.bottom - rect.bottom;
    const spaceAbove = rect.top - Math.max(bounds.top, topbar?.bottom ?? bounds.top);
    const openDown = spaceBelow >= 200 || spaceBelow >= spaceAbove;

    setPanelStyle({
      top: openDown ? 'calc(100% + 6px)' : undefined,
      bottom: openDown ? undefined : 'calc(100% + 6px)',
      maxWidth: Math.min(420, rect.right - bounds.left - 12),
      maxHeight: Math.max(0, Math.min(240, (openDown ? spaceBelow : spaceAbove) - 12)),
    });
  }, []);

  const toggle = useCallback(() => {
    if (!open) updatePosition();
    setOpen((v) => !v);
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      const target = e.target as Node;
      if (
        triggerRef.current && !triggerRef.current.contains(target) &&
        panelRef.current && !panelRef.current.contains(target)
      ) close();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') close();
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open, close, updatePosition]);

  const filteredOptions = useMemo(() => {
    if (!showSearch || !searchQuery.trim()) return options;
    const q = searchQuery.toLowerCase();
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.id.toLowerCase().includes(q));
  }, [options, showSearch, searchQuery]);

  const panel = open
    ? (
        <div
          ref={panelRef}
          className="sselect-panel"
          role="listbox"
          style={panelStyle}
        >
          {showSearch && (
            <div className="model-search-bar" onMouseDown={(e) => e.stopPropagation()}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                <circle cx="11" cy="11" r="8"/>
                <line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
              <input
                className="model-search-input"
                type="text"
                placeholder="Search..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                spellCheck="false"
                autoComplete="off"
                ref={searchRef}
              />
              {searchQuery && (
                <button type="button" className="model-search-clear" onClick={() => setSearchQuery('')} aria-label="Clear search">×</button>
              )}
            </div>
          )}
          <ul className="sselect-options-list">
            {filteredOptions.length === 0 ? (
              <div className="model-empty">No options found.</div>
            ) : (
              filteredOptions.map((opt) => (
                <li
                  key={opt.id}
                  role="option"
                  aria-selected={opt.id === value}
                  aria-disabled={opt.disabled}
                  className={`sselect-option${opt.id === value ? ' selected' : ''}${opt.disabled ? ' disabled' : ''}`}
                  title={opt.disabledReason}
                  onMouseDown={() => {
                    if (opt.disabled) return;
                    onChange(opt.id);
                    setOpen(false);
                  }}
                >
                  {renderIcon && (
                    <span className="sselect-icon" aria-hidden="true">{renderIcon(opt.id)}</span>
                  )}
                  <span className="sselect-option-label">{opt.label}</span>
                  {opt.disabled && <small>Not supported yet</small>}
                  <svg className="sselect-option-check" aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </li>
              ))
            )}
          </ul>
        </div>
      )
    : null;

  return (
    <div className={`sselect${open ? ' open' : ''}`} aria-label={ariaLabel}>
      <button
        ref={triggerRef}
        type="button"
        className="sselect-trigger"
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {renderIcon && (
          <span className="sselect-icon" aria-hidden="true">{renderIcon(value)}</span>
        )}
        <span className="sselect-value">{selectedLabel}</span>
        <svg className="sselect-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {panel}
    </div>
  );
}

// Alias — SelectField and ModelSelect both now use StyledSelect under the hood
function SelectField<T extends string>(props: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (value: T) => void;
  ariaLabel: string;
  renderIcon?: (id: T) => React.ReactNode;
}) {
  return <StyledSelect {...props} />;
}

/** A miniature Spacron window for the Mode picker: sidebar, a few chat lines,
 *  and the composer. `half` shows only its right half, laid over a light mock
 *  to draw the split System thumbnail. */
function ModeMock({ tone, half = false }: { tone: 'light' | 'dark'; half?: boolean }) {
  return (
    <span className={`mode-mock mode-mock-${tone}${half ? ' mode-mock-half' : ''}`} aria-hidden="true">
      <span className="mode-mock-side"><span className="mode-mock-dot" /></span>
      <span className="mode-mock-main">
        <span className="mode-mock-line accent" style={{ width: '42%' }} />
        <span className="mode-mock-line" style={{ width: '64%' }} />
        <span className="mode-mock-line" style={{ width: '48%' }} />
        <span className="mode-mock-line accent" style={{ width: '38%' }} />
        <span className="mode-mock-input"><span className="mode-mock-send" /></span>
      </span>
    </span>
  );
}

function SettingRow({
  title,
  searchKey,
  detail,
  children,
}: {
  title: string | React.ReactNode;
  searchKey?: string;
  detail?: string;
  children: React.ReactNode;
}) {
  const key = searchKey ?? (typeof title === 'string' ? settingsSearchKey(title) : '');
  return (
    <div className="settings-control-row" data-settings-key={key}>
      <div className="settings-control-copy">
        <span>{title}</span>
        {detail && <small>{detail}</small>}
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

function SkillChevron({ open }: { open: boolean }) {
  return (
    <svg className={`skill-chevron${open ? ' open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/** A settings row whose title opens a read-only panel under it (built-in skills). */
function SkillRow({
  title,
  detail,
  expanded,
  onToggleOpen,
  body,
  children,
}: {
  title: string;
  detail?: string;
  expanded: boolean;
  onToggleOpen: () => void;
  body: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="settings-control-row skill-row" data-settings-key={settingsSearchKey(title)}>
      <button type="button" className="settings-control-copy skill-open-btn" aria-expanded={expanded} onClick={onToggleOpen} title={expanded ? 'Collapse' : 'Read what this skill does'}>
        <span>{title} <SkillChevron open={expanded} /></span>
        {detail && <small>{detail}</small>}
      </button>
      <div className="settings-control">{children}</div>
      {expanded && <div className="skill-body">{body}</div>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="settings-card" data-settings-section={settingsSearchKey(title)}>
      <h3>{title}</h3>
      <div className="settings-card-body">{children}</div>
    </section>
  );
}

function LiveVoiceSection() {
  const custom = useStore(customProviders);
  const [settings, setSettings] = useState(getLiveVoiceSettings);
  const [models, setModels] = useState<Awaited<ReturnType<typeof listProviderModels>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [catalogVoices, setCatalogVoices] = useState<{ provider: string; options: { id: string; label: string }[] }>();
  const [voiceCatalogFailed, setVoiceCatalogFailed] = useState(false);
  const [customVoice, setCustomVoice] = useState(false);
  const [microphones, setMicrophones] = useState<{ id: string; label: string }[]>([]);
  const voiceCatalog = settings.model && settings.provider === 'xai' ? 'xai'
    : settings.provider === 'google' && /^gemini-4(?:[.-].*)?-live(?:-|$)/.test(settings.model) ? 'google-live' : '';

  useEffect(() => {
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!media?.enumerateDevices) return;
    let current = true;
    const loadDevices = () => {
      void media.enumerateDevices()
        .then((list) => {
          if (!current) return;
          const inputs = list
            .filter((device) => device.kind === 'audioinput' && device.deviceId && device.deviceId !== 'default' && device.deviceId !== 'communications')
            .map((device, index) => ({
              id: device.deviceId,
              label: device.label?.trim() || `Microphone ${index + 1}`,
            }));
          setMicrophones(inputs);
        })
        .catch(() => {});
    };
    loadDevices();
    media.addEventListener?.('devicechange', loadDevices);
    return () => {
      current = false;
      media.removeEventListener?.('devicechange', loadDevices);
    };
  }, []);

  function update(next: LiveVoiceSettings) {
    saveLiveVoiceSettings(next);
    setSettings(next);
  }

  useEffect(() => {
    let current = true;
    setLoading(true);
    setModels([]);
    setError('');
    void listProviderModels(settings.provider, 'realtime')
      .then((catalog) => {
        if (current) setModels(catalog.filter(({ id, supported }) =>
          supported !== false && (settings.provider !== 'openai' || (/realtime/i.test(id) && !/transcri|whisper/i.test(id))),
        ));
      })
      .catch((failure) => { if (current) setError(String(failure)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [settings.provider, refresh]);

  useEffect(() => {
    setCatalogVoices(undefined);
    setVoiceCatalogFailed(false);
    if (!voiceCatalog) return;
    let current = true;
    void invoke<{ id: string; name: string }[]>('read_aloud_voices', { provider: voiceCatalog })
      .then((voices) => {
        if (current && voices.length) {
          setCatalogVoices({ provider: voiceCatalog, options: voices.map(({ id, name }) => ({ id, label: name })) });
        }
      })
      .catch(() => { if (current) setVoiceCatalogFailed(true); });
    return () => { current = false; };
  }, [voiceCatalog, refresh]);

  const modelAvailable = models.some(({ id }) => id === settings.model);
  const requiresVoice = liveVoiceRequiresVoice(settings.provider);
  const voiceOptions = catalogVoices?.provider === voiceCatalog
    ? catalogVoices.options : liveVoicePresets(settings.provider, settings.model);
  const manualVoice = customVoice || Boolean(settings.voice && !voiceOptions.some(({ id }) => id === settings.voice));
  return (
    <Section title="Live Voice">
      <SettingRow title="Provider">
        <SelectField<LiveVoiceSettings['provider']>
          value={settings.provider}
          options={[
            { id: 'openai', label: 'OpenAI' }, { id: 'google', label: 'Gemini Live' },
            { id: 'xai', label: 'xAI' }, { id: 'vercel', label: 'Vercel AI Gateway' },
            ...custom.map(({ id, name }) => ({ id, label: name })),
          ]}
          onChange={(provider) => {
            setCustomVoice(false);
            update({ provider, model: '', voice: provider === 'openai' ? 'alloy' : provider === 'xai' ? 'ara' : '' });
          }}
          renderIcon={providerIcon}
          ariaLabel="Live Voice provider"
        />
      </SettingRow>
      <SettingRow title="Model">
        <div className="settings-live-voice-actions settings-live-voice-model-actions">
          <SelectField
            value={settings.model}
            options={[
              { id: '', label: loading ? 'Loading models…' : 'Choose a model' },
              ...(!modelAvailable && settings.model ? [{ id: settings.model, label: settings.model }] : []),
              ...models,
            ]}
            onChange={(model) => {
              if (model === settings.model) return;
              setCustomVoice(false);
              const presets = liveVoicePresets(settings.provider, model);
              const voice = settings.provider === 'xai' && model ? 'ara' : requiresVoice ? presets[0]?.id ?? '' : '';
              update({ ...settings, model, voice });
            }}
            ariaLabel="Live Voice model"
          />
          <button className="settings-secondary" type="button" disabled={loading} onClick={() => setRefresh((value) => value + 1)}>Refresh</button>
        </div>
      </SettingRow>
      <SettingRow title="Voice" detail={voiceCatalog && voiceCatalogFailed
        ? 'The voice catalog is unavailable. You can use a preset or enter a voice ID.'
        : 'Choose a voice for the selected live model.'}>
        <div className="settings-live-voice-actions">
          {voiceOptions.length > 0 && <StyledSelect
            value={manualVoice ? '__custom__' : settings.voice}
            options={[
              { id: '', label: requiresVoice ? 'Choose a voice' : 'Provider default', disabled: requiresVoice },
              ...voiceOptions,
              { id: '__custom__', label: 'Enter voice ID' },
            ]}
            showSearch={voiceOptions.length > 10}
            onChange={(voice) => {
              setCustomVoice(voice === '__custom__');
              if (voice !== '__custom__') update({ ...settings, voice });
            }}
            ariaLabel="Live Voice voice"
          />}
          {(manualVoice || voiceOptions.length === 0) && <input aria-label="Live Voice voice ID" value={settings.voice} disabled={!settings.model}
            placeholder={requiresVoice ? 'Provider voice ID' : 'Provider default'}
            onChange={(event) => update({ ...settings, voice: event.target.value })} />}
        </div>
      </SettingRow>
      <SettingRow title="Microphone">
        <SelectField
          value={settings.deviceId ?? ''}
          options={[
            { id: '', label: 'Default microphone' },
            ...(settings.deviceId && !microphones.some(({ id }) => id === settings.deviceId)
              ? [{ id: settings.deviceId, label: 'Saved microphone' }]
              : []),
            ...microphones,
          ]}
          onChange={(deviceId) => update({ ...settings, deviceId })}
          ariaLabel="Live Voice microphone"
        />
      </SettingRow>
      <SettingRow title="Push to talk" detail="Hold Space to speak.">
        <Toggle
          label="Toggle live voice push to talk"
          checked={Boolean(settings.pushToTalk)}
          onChange={(pushToTalk) => update({ ...settings, pushToTalk })}
        />
      </SettingRow>
      {settings.provider === 'google' && (
        <SettingRow title="See and control windows" detail="You allow each window first. Pictures of it go to Google until the call ends. Needs Allow computer use.">
          <Toggle
            label="Toggle live voice window control"
            checked={Boolean(settings.desktopControl)}
            onChange={(desktopControl) => update({ ...settings, desktopControl })}
          />
        </SettingRow>
      )}
      <SettingRow title="Preview">
        <LiveAgentVoice key={JSON.stringify(settings)} disabled={!modelAvailable || (requiresVoice && !settings.voice.trim())} preview={settings} />
      </SettingRow>
      {error && <p role="status" className="shell-hint">
        {error.includes('No API key configured') ? 'Save a key for this provider under Settings → Connections.' : error.replace(/^Error: /, '')}
      </p>}
      {!loading && !error && models.length === 0 && <p className="shell-hint">The provider returned no Realtime models.</p>}
    </Section>
  );
}

function ReadAloudSection() {
  const settings = useStore(readAloudSettings);
  const speakCompletions = useStore(speakAgentCompletions);
  const engineDetail = settings.engine === 'system'
    ? 'Uses the voices built into your computer. Free and offline.'
    : settings.engine === 'edge'
      ? 'Uses Microsoft Edge\'s online neural voices. Free, no API key required.'
      : settings.engine === 'kokoro'
        ? 'Runs Kokoro 82M locally via ONNX Runtime. Free and offline after a one-time ~120 MB download.'
        : 'Uses AI-generated speech.';

  return (
    <Section title="Read aloud">
      <SettingRow
        title="Read agent completions aloud"
        detail="When an agent finishes, fails or needs you."
      >
        <Toggle label="Read completions aloud" checked={speakCompletions} onChange={speakAgentCompletions.set} />
      </SettingRow>
      <SettingRow title="Voice engine" detail={engineDetail}>
        <SelectField
          value={settings.engine}
          options={[...READ_ALOUD_ENGINES]}
          onChange={(engine: ReadAloudEngine) => readAloudSettings.update((s) => ({ ...s, engine }))}
          ariaLabel="Read aloud voice engine"
          renderIcon={providerIcon}
        />
      </SettingRow>
      {settings.engine === 'system' ? (
        <SettingRow title="Preview">
          <button className="settings-secondary" onClick={previewReadAloud}>Test voice</button>
        </SettingRow>
      ) : settings.engine === 'edge' ? (
        <ReadAloudEdgeSettings settings={settings} />
      ) : settings.engine === 'kokoro' ? (
        <ReadAloudKokoroSettings settings={settings} />
      ) : isLocalSpeechEngine(settings.engine) ? (
        <ReadAloudLocalSettings key={settings.engine} engine={settings.engine} settings={settings} />
      ) : <ReadAloudCloudSettings key={settings.engine} engine={settings.engine} settings={settings} />}
    </Section>
  );
}

function ReadAloudLocalSettings({ engine, settings }: { engine: LocalSpeechEngine; settings: ReadAloudSettings }) {
  const baseUrl = localSpeechUrl(settings, engine);
  const { models, status, refresh } = useLocalSpeechModels(engine, baseUrl);
  const selectedModel = settings.models?.[engine]?.trim() ?? '';
  const defaultModel = readAloudModelFor({ ...settings, models: undefined }, engine);
  const [manualModel, setManualModel] = useState(false);
  const manualOption = '<manual>';
  const options = [
    { id: '', label: `Default (${defaultModel})` },
    ...models.map(({ id, name }) => ({ id, label: name })),
  ];
  if (selectedModel && !options.some(({ id }) => id === selectedModel)) {
    options.push({ id: selectedModel, label: selectedModel });
  }
  options.push({ id: manualOption, label: 'Enter model ID' });
  function saveModel(value: string) {
    readAloudSettings.update((s) => ({ ...s, models: { ...s.models, [engine]: value } }));
  }
  const detail = engine === 'ollama'
    ? 'Start Ollama and download a speech model, such as phonon.'
    : engine === 'lmstudio'
      ? 'Enter the address of your LM Studio speech bridge that serves /v1/audio/speech.'
      : 'Enter the address of a local OpenAI-compatible speech server.';
  return <>
    <SettingRow title="Speech server" detail={detail}>
      <input aria-label="Speech server URL" placeholder={localSpeechUrl({ ...settings, speechUrls: undefined }, engine) || 'http://127.0.0.1:8880/v1'}
        value={settings.speechUrls?.[engine] ?? ''} onChange={(e) => {
          const value = e.target.value;
          readAloudSettings.update((s) => ({ ...s, speechUrls: { ...s.speechUrls, [engine]: value } }));
        }} />
    </SettingRow>
    <SettingRow title="Speech model" detail={status === 'unavailable'
      ? 'The model list is unavailable. You can still enter a model ID.'
      : status === 'ready' && !models.length ? 'The server listed no speech models.' : undefined}>
      <ModelSelect value={manualModel ? manualOption : selectedModel} models={options} label="Speech model"
        onChange={(value) => {
          setManualModel(value === manualOption);
          if (value !== manualOption) saveModel(value);
        }} />
    </SettingRow>
    {manualModel && <SettingRow title="Model ID">
      <input aria-label="Speech model ID" value={settings.models?.[engine] ?? ''} onChange={(e) => saveModel(e.target.value)}
        placeholder={defaultModel} maxLength={160} spellCheck={false} />
    </SettingRow>}
    <SettingRow title="Voice" detail="Leave blank to use the server's default voice.">
      <input aria-label="Speech voice" value={settings.voices[engine] ?? ''} onChange={(e) => {
        const value = e.target.value;
        readAloudSettings.update((s) => ({ ...s, voices: { ...s.voices, [engine]: value } }));
      }} />
    </SettingRow>
    <div className="settings-action-row">
      <button className="settings-secondary" onClick={refresh} disabled={status === 'loading' || !baseUrl}>
        {status === 'loading' ? 'Refreshing...' : 'Refresh models'}
      </button>
      <button className="settings-secondary" onClick={previewReadAloud}>Test voice</button>
    </div>
  </>;
}

function modelPhaseLabel(phase: string): string {
  switch (phase) {
    case 'main': return 'Main Model';
    case 'voices': return 'Voices Package';
    case 'lexicon': return 'Pronunciation Lexicon';
    case 'runtime': return 'ONNX Runtime';
    case 'decoder': return 'Decoder';
    case 'tokenizer': return 'Tokenizer';
    case 'preprocessor': return 'Preprocessor';
    default: return 'Initializing';
  }
}

function LocalModelCard({
  model,
  progressInfo,
  onDownload,
  onCancel,
  onDelete,
}: {
  model: any;
  progressInfo?: { progress: number; phase: string };
  onDownload: (id: string) => void;
  onCancel: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="local-model-row">
      <div>
        <strong>{model.name} <span>({model.downloaded && model.downloaded_size_bytes ? formatBytes(model.downloaded_size_bytes) : model.size})</span></strong>
        <p>{model.description}</p>
      </div>
      <div className="local-model-actions">
        {model.downloaded ? (
          <>
            <span className="local-model-status ready">Ready</span>
            <button type="button" className="settings-danger" onClick={() => onDelete(model.id)}>Delete</button>
          </>
        ) : progressInfo ? (
          <>
            <span className="local-model-status">{modelPhaseLabel(progressInfo.phase)} {Math.round(progressInfo.progress)}%</span>
            <button type="button" className="settings-secondary" onClick={() => onCancel(model.id)}>Cancel</button>
          </>
        ) : (
          <button type="button" className="settings-secondary" onClick={() => onDownload(model.id)}>Download</button>
        )}
      </div>
      {progressInfo && (
        <div className="local-model-progress">
          <div><div style={{ width: `${progressInfo.progress}%` }} /></div>
        </div>
      )}
    </div>
  );
}

function ReadAloudEdgeSettings({ settings }: { settings: ReadAloudSettings }) {
  const voice = readAloudVoiceFor(settings, 'edge');
  const [liveVoices, setLiveVoices] = useState<{ id: string; label: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [voicesError, setVoicesError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    setLoading(true);
    setVoicesError('');
    void invoke<{ id: string; name: string; detail?: string | null }[]>('read_aloud_voices', { provider: 'edge' })
      .then((list) => {
        if (active) setLiveVoices(list.map((v) => ({ id: v.id, label: v.name })));
      })
      .catch((error) => {
        if (active) setVoicesError(explainError(error).summary);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [refreshTick]);

  const baseVoices = liveVoices.length > 0 ? liveVoices : EDGE_READ_ALOUD_VOICES;
  const voiceOptions = voice && !baseVoices.some((option) => option.id === voice)
    ? [{ id: voice, label: voice }, ...baseVoices]
    : baseVoices;

  const setVoice = (next: string) => readAloudSettings.update((s) => ({
    ...s,
    voices: { ...s.voices, edge: next },
  }));

  return (
    <>
      <p className="shell-hint">Uses Microsoft Edge&apos;s online read-aloud service (no API key needed; requires internet).</p>
      <SettingRow
        title="Voice"
        detail={voicesError ? `Using built-in voice list (${voicesError})` : undefined}
      >
        <div className="read-aloud-controls">
          <StyledSelect value={voice} options={voiceOptions} onChange={setVoice} ariaLabel="Edge TTS voice" showSearch />
          <button className="settings-secondary" onClick={() => setRefreshTick((v) => v + 1)} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
          <button className="settings-secondary" onClick={previewReadAloud} disabled={!voice}>Test voice</button>
        </div>
      </SettingRow>
    </>
  );
}

function ReadAloudKokoroSettings({ settings }: { settings: ReadAloudSettings }) {
  const voice = readAloudVoiceFor(settings, 'kokoro');
  const [installed, setInstalled] = useState<boolean | null>(null);
  const [installedSizeBytes, setInstalledSizeBytes] = useState<number | null>(null);
  const [progressInfo, setProgressInfo] = useState<{ progress: number; phase: string } | null>(null);
  const [statusError, setStatusError] = useState('');

  const refreshStatus = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const models = await invoke<any[]>('list_downloadable_models');
      const kokoro = models.find((m) => m.id === 'kokoro-tts');
      setInstalled(Boolean(kokoro?.downloaded));
      setInstalledSizeBytes(typeof kokoro?.downloaded_size_bytes === 'number' ? kokoro.downloaded_size_bytes : null);
    } catch (error) {
      setStatusError(explainError(error).summary);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlistenProgress: (() => void) | undefined;
    let unlistenError: (() => void) | undefined;
    let unlistenCancelled: (() => void) | undefined;

    const setup = async () => {
      unlistenProgress = await listen<any>('download-progress', (event) => {
        const { model_id, progress, phase } = event.payload;
        if (model_id !== 'kokoro-tts') return;
        if (phase === 'done') {
          setProgressInfo(null);
          void refreshStatus();
          showToast('Kokoro model downloaded and ready', 'success');
        } else {
          setProgressInfo({ progress, phase });
        }
      });
      unlistenError = await listen<any>('download-error', (event) => {
        const { model_id, error } = event.payload;
        if (model_id !== 'kokoro-tts') return;
        setProgressInfo(null);
        setStatusError(String(error));
        showToast(`Failed to download Kokoro: ${error}`, 'error');
      });
      unlistenCancelled = await listen<any>('download-cancelled', (event) => {
        const { model_id } = event.payload;
        if (model_id !== 'kokoro-tts') return;
        setProgressInfo(null);
        void refreshStatus();
      });
    };

    void setup();
    return () => {
      if (unlistenProgress) unlistenProgress();
      if (unlistenError) unlistenError();
      if (unlistenCancelled) unlistenCancelled();
    };
  }, [refreshStatus]);

  const startDownload = async () => {
    setStatusError('');
    setProgressInfo({ progress: 0, phase: 'initiating' });
    try {
      await invoke('download_model', { modelId: 'kokoro-tts' });
    } catch (error) {
      setProgressInfo(null);
      const summary = explainError(error).summary;
      setStatusError(summary);
      showToast(summary, 'error');
    }
  };

  const cancelDownload = async () => {
    try {
      await invoke('cancel_download', { modelId: 'kokoro-tts' });
    } catch (error) {
      showToast(String(error), 'error');
    }
  };

  const deleteModel = async () => {
    try {
      await invoke('delete_model', { modelId: 'kokoro-tts' });
      void refreshStatus();
      showToast('Kokoro model deleted', 'success');
    } catch (error) {
      showToast(String(error), 'error');
    }
  };

  const setVoice = (next: string) => readAloudSettings.update((s) => ({
    ...s,
    voices: { ...s.voices, kokoro: next },
  }));

  return (
    <>
      <SettingRow
        title="Local model"
        detail={installed
          ? `Ready / Offline${installedSizeBytes ? ` (${formatBytes(installedSizeBytes)})` : ''}.`
          : 'Downloads Kokoro 82M (~120 MB) + ONNX Runtime once into your Spacron models folder.'}
      >
        <div className="read-aloud-controls">
          {installed ? (
            <button type="button" className="settings-danger" onClick={() => void deleteModel()}>Delete model</button>
          ) : progressInfo ? (
            <button type="button" className="settings-secondary" onClick={() => void cancelDownload()}>
              Cancel ({modelPhaseLabel(progressInfo.phase)} · {Math.round(progressInfo.progress)}%)
            </button>
          ) : (
            <button type="button" className="settings-primary" onClick={() => void startDownload()} disabled={installed === null}>
              Download Kokoro (~120 MB)
            </button>
          )}
        </div>
      </SettingRow>
      {progressInfo && (
        <div style={{ width: '100%', marginBottom: '8px' }}>
          <div style={{ height: '6px', width: '100%', background: 'var(--bg-active)', borderRadius: '3px', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${progressInfo.progress}%`, background: 'var(--accent)', transition: 'width 0.15s ease' }} />
          </div>
        </div>
      )}
      {statusError && <p className="shell-hint">{statusError}</p>}
      <SettingRow title="Voice">
        <div className="read-aloud-controls">
          <StyledSelect value={voice} options={KOKORO_READ_ALOUD_VOICES} onChange={setVoice} ariaLabel="Kokoro voice" showSearch />
          <button className="settings-secondary" onClick={previewReadAloud} disabled={!installed || !voice}>Test voice</button>
        </div>
      </SettingRow>
    </>
  );
}

interface ReadAloudSpeechModel {
  id: string;
  name: string;
  voices: string[];
}

function ReadAloudCloudSettings({ engine, settings }: { engine: CloudReadAloudEngine; settings: ReadAloudSettings }) {
  const model = readAloudModelFor(settings, engine);
  const voice = readAloudVoiceFor(settings, engine);
  const vendor = READ_ALOUD_ENGINES.find(({ id }) => id === engine)?.label ?? engine;
  const keyUrl = engine === 'elevenlabs' ? 'https://elevenlabs.io/app/settings/api-keys'
    : engine === 'minimax' ? 'https://platform.minimax.io/console/keys'
    : engine === 'fish' ? 'https://fish.audio/app/api-keys/' : null;
  const [keyInput, setKeyInput] = useState('');
  const [keyExists, setKeyExists] = useState<boolean | null>(null);
  const [savingKey, setSavingKey] = useState(false);
  const [keyError, setKeyError] = useState('');
  const [accountVoices, setAccountVoices] = useState<{ id: string; label: string }[]>([]);
  const [voicesError, setVoicesError] = useState('');
  const modelCatalogCommand = engine === 'openrouter' ? 'read_aloud_openrouter_models'
    : engine !== 'xai' ? 'read_aloud_provider_models' : null;
  const canLoadModels = modelCatalogCommand !== null && (engine === 'openrouter' || keyExists === true);
  const [liveModels, setLiveModels] = useState<ReadAloudSpeechModel[] | null>(null);
  const [modelsError, setModelsError] = useState('');
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsRefresh, setModelsRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    void invoke<boolean>('provider_api_key_exists', { provider: engine })
      .then((exists) => { if (active) setKeyExists(exists); })
      .catch((error) => {
        if (active) {
          setKeyExists(null);
          setKeyError(explainError(error).summary);
        }
      });
    return () => { active = false; };
  }, [engine]);

  useEffect(() => {
    if (engine === 'openai' || engine === 'openrouter' || engine === 'groq' || engine === 'google' || engine === 'vercel' || !keyExists || savingKey) return;
    let active = true;
    void invoke<{ id: string; name: string; detail?: string | null }[]>('read_aloud_voices', { provider: engine })
      .then((list) => { if (active) setAccountVoices(list.map((v) => ({ id: v.id, label: v.detail ? `${v.name} (${v.detail})` : v.name }))); })
      .catch((error) => { if (active) setVoicesError(explainError(error).summary); });
    return () => { active = false; };
  }, [engine, keyExists, savingKey]);

  useEffect(() => {
    if (!modelCatalogCommand || !canLoadModels || savingKey) {
      setModelsLoading(false);
      return;
    }
    let active = true;
    setModelsError('');
    setLiveModels(null);
    setModelsLoading(true);
    void invoke<ReadAloudSpeechModel[]>(modelCatalogCommand, engine === 'openrouter' ? undefined : { provider: engine })
      .then((list) => { if (active) setLiveModels(list); })
      .catch((error) => { if (active) setModelsError(explainError(error).summary); })
      .finally(() => { if (active) setModelsLoading(false); });
    return () => { active = false; };
  }, [engine, modelCatalogCommand, canLoadModels, savingKey, modelsRefresh]);

  const selectedRouterModel = engine === 'openrouter' ? liveModels?.find((item) => item.id === model) : undefined;
  // Fish Audio models carry their voice list, like OpenRouter's.
  const selectedFishModel = engine === 'fish' ? liveModels?.find((item) => item.id === model) : undefined;
  const setModel = (next: string) => {
    const routerModel = engine === 'openrouter' ? liveModels?.find((item) => item.id === next) : undefined;
    readAloudSettings.update((s) => {
      const updated = { ...s, models: { ...s.models, [engine]: next } };
      if (engine === 'groq' && model.includes('arabic') !== next.includes('arabic')) {
        return { ...updated, voices: { ...s.voices, groq: next.includes('arabic') ? 'fahad' : 'troy' } };
      }
      if (engine === 'openai' && next.startsWith('tts-1') && !['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'].includes(readAloudVoiceFor(s, engine))) {
        return { ...updated, voices: { ...s.voices, openai: 'alloy' } };
      }
      if (engine === 'fish') {
        const fishModel = liveModels?.find((item) => item.id === next);
        const kept = s.fishVoices?.[next] ?? readAloudVoiceFor(s, 'fish');
        const voiceForModel = !fishModel || fishModel.voices.includes(kept) ? kept : 'default';
        return { ...updated, fishVoices: { ...s.fishVoices, [next]: voiceForModel } };
      }
      if (!routerModel) return updated;
      const savedVoice = readAloudVoiceFor(updated, 'openrouter');
      return {
        ...updated,
        openRouterVoices: {
          ...s.openRouterVoices,
          [next]: routerModel.voices.includes(savedVoice) ? savedVoice : routerModel.voices[0],
        },
      };
    });
  };
  const setVoice = (next: string) => readAloudSettings.update((s) => engine === 'openrouter'
    ? { ...s, openRouterVoices: { ...s.openRouterVoices, [model]: next } }
    : engine === 'fish' ? { ...s, fishVoices: { ...s.fishVoices, [model]: next } }
    : engine === 'vercel' ? { ...s, vercelVoices: { ...s.vercelVoices, [model]: next } }
    : { ...s, voices: { ...s.voices, [engine]: next } });

  const saveKey = async (value: string) => {
    const key = value.trim();
    setKeyError('');
    setSavingKey(true);
    try {
      await invoke(key ? 'provider_api_key_set' : 'provider_api_key_delete',
        key ? { provider: engine, apiKey: key } : { provider: engine });
      setAccountVoices([]);
      setVoicesError('');
      setLiveModels(null);
      setModelsError('');
      setKeyExists(Boolean(key));
      setModelsRefresh((version) => version + 1);
      setKeyInput('');
    } catch (error) {
      setKeyError(explainError(error).summary);
    } finally {
      setSavingKey(false);
    }
  };

  // MiniMax's general catalog can return only text models. Keep its documented
  // speech options available when the provider returns no speech model IDs.
  const usingMiniMaxPresets = engine === 'minimax' && !liveModels?.length;
  const modelOptions = liveModels && !usingMiniMaxPresets
    ? liveModels.map(({ id, name }) => ({ id, label: name }))
    : engine === 'openai' || engine === 'minimax' || engine === 'elevenlabs' || engine === 'groq' || engine === 'google' || engine === 'fish' ? [...READ_ALOUD_MODELS[engine]] : [];
  if (((engine === 'elevenlabs' && liveModels === null) || usingMiniMaxPresets)
    && !modelOptions.some((option) => option.id === model)) {
    modelOptions.unshift({ id: model, label: model });
  }
  const fishVoiceLabel = (id: string) => accountVoices.find((v) => v.id === id)?.label ?? (id === 'default' ? 'Fish default voice' : id);
  const availableVoices = engine === 'openrouter'
    ? (selectedRouterModel?.voices ?? []).map((id) => ({ id, label: id }))
    : engine === 'fish' ? (selectedFishModel?.voices ?? accountVoices.map((v) => v.id)).map((id) => ({ id, label: fishVoiceLabel(id) }))
    : engine === 'groq' ? (model.includes('arabic') ? ['fahad', 'lulwa', 'noura'].map((id) => ({ id, label: id })) : GROQ_READ_ALOUD_VOICES)
    : engine === 'google' ? GEMINI_READ_ALOUD_VOICES
    : engine === 'openai' ? (model.startsWith('tts-1') ? OPENAI_READ_ALOUD_VOICES.filter(({ id }) => ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'].includes(id)) : OPENAI_READ_ALOUD_VOICES)
      : engine === 'xai' && !accountVoices.length ? XAI_READ_ALOUD_VOICES : accountVoices;
  const voiceOptions = voice && !availableVoices.some((option) => option.id === voice)
    ? [{ id: voice, label: voice === ELEVENLABS_DEFAULT_VOICE ? 'Rachel' : voice === 'default' && engine === 'fish' ? 'Fish default voice' : voice }, ...availableVoices]
    : availableVoices;
  const status = keyExists === null ? (keyError ? 'Could not check the OS keychain.' : 'Checking for an API key…')
    : keyExists ? `Using the ${vendor} API key saved in the OS keychain. Cloud speech uses your API balance.`
      : keyUrl ? `Add a ${vendor} API key below.` : `Add a ${vendor} API key under AI Providers > API keys.`;
  const selectionUnavailable = liveModels !== null && (engine === 'openrouter'
    ? !selectedRouterModel?.voices.includes(voice)
    : !modelOptions.some((option) => option.id === model));
  if (model && modelCatalogCommand && !modelOptions.some((option) => option.id === model)) {
    modelOptions.unshift({ id: model, label: model });
  }
  const modelDetail = modelsLoading ? 'Loading speech models…'
    : modelsError || (usingMiniMaxPresets && liveModels ? 'Using built-in MiniMax speech models.'
      : liveModels?.length === 0 ? 'The provider returned no speech models.'
      : selectionUnavailable ? 'Choose an available speech model.' : undefined);

  return (
    <>
      {engine === 'openrouter' && <p className="shell-hint">Models come from OpenRouter's public speech catalog; listing does not confirm your key has access.</p>}
      {engine === 'xai' && <p className="shell-hint">xAI uses its speech endpoint directly; this engine has no selectable speech model.</p>}
      {(modelCatalogCommand || modelOptions.length > 0) && (
        <SettingRow title="Speech model" detail={modelDetail}>
          <div className="read-aloud-controls">
            <StyledSelect value={model} options={modelOptions} onChange={setModel} ariaLabel="Read aloud speech model" showSearch={modelCatalogCommand !== null} />
            {canLoadModels && (
              <button className="settings-secondary" onClick={() => setModelsRefresh((revision) => revision + 1)} disabled={modelsLoading || savingKey}>
                {modelsLoading ? 'Refreshing…' : 'Refresh models'}
              </button>
            )}
          </div>
        </SettingRow>
      )}
      <SettingRow title="Voice" detail={voicesError || (engine === 'fish' && selectedFishModel ? `Voices for ${selectedFishModel.name}. Each model keeps its own voice.` : undefined)}>
        <div className="read-aloud-controls">
          {engine === 'vercel' ? (
            <input aria-label="Read aloud voice ID" value={settings.vercelVoices?.[model] ?? ''}
              placeholder="Model default" maxLength={256} disabled={!model}
              onChange={(event) => setVoice(event.target.value)} />
          ) : <StyledSelect value={voice} options={voiceOptions} onChange={setVoice} ariaLabel="Read aloud voice" showSearch={voiceOptions.length > 10} />}
          <button className="settings-secondary" onClick={previewReadAloud}
            disabled={!keyExists || savingKey || selectionUnavailable || (engine === 'vercel' ? !model || modelsLoading || Boolean(modelsError) : !voice)}>Test voice</button>
        </div>
      </SettingRow>
      {keyUrl ? (
        <SettingRow title={`${vendor} API key`} detail={status}>
          <div className="read-aloud-key-controls">
            <input
              type="password"
              value={keyInput}
              onChange={(event) => setKeyInput(event.target.value)}
              aria-label={`${vendor} API key`}
              placeholder={keyExists ? 'Key saved in OS keychain' : `Paste your ${vendor} key`}
            />
            <div className="read-aloud-controls">
              <button className="settings-primary" onClick={() => void saveKey(keyInput)} disabled={savingKey || (keyExists === null && !keyError) || !keyInput.trim()}>Save key</button>
              <button className="settings-secondary" onClick={() => void saveKey('')} disabled={savingKey || !keyExists}>Clear key</button>
              <button className="settings-link-button" onClick={() => openExternalUrl(keyUrl)}>Get a key</button>
            </div>
          </div>
        </SettingRow>
      ) : <p className="shell-hint">{status}</p>}
      {keyError && <p className="shell-hint">{keyError}</p>}
    </>
  );
}

/**
 * Settings > AI Providers > Jev decisions. Where the real Jev is reached
 * and which saved key pays for it: TypeSafe, OpenRouter, Vercel AI Gateway, or
 * a custom provider that serves `/systemone` (e.g. a LiteLLM proxy). Only
 * sources that run Jev are listed; custom ones are probed first.
 */
function JevConnectionSection() {
  const [typesafeKeyInput, setTypesafeKeyInput] = useState('');
  const [keyError, setKeyError] = useState('');
  const [sourceKeyExists, setSourceKeyExists] = useState<boolean | null>(null);
  const via = (useStore(jevProvider) as string) || 'typesafe';
  const agentTool = useStore(jevAgentTool) === true;
  const [agentUsage, setAgentUsage] = useState<JevAgentUsage | null>(null);
  useEffect(() => { void jevAgentUsage().then(setAgentUsage); }, [agentTool]);
  const customList = useStore(customProviders) as CustomProvider[];
  const [jevCustom, setJevCustom] = useState<{ id: string; label: string }[]>([]);

  // Custom providers are offered only once their /systemone route answers.
  useEffect(() => {
    let active = true;
    void Promise.all(
      customList.map(async (p): Promise<{ id: string; label: string } | null> => (
        (await invoke<boolean>('jev_source_supported', { provider: p.id }).catch(() => false)) ? { id: p.id, label: p.name } : null
      )),
    ).then((found) => {
      if (active) setJevCustom(found.filter((p): p is { id: string; label: string } => p !== null));
    });
    return () => { active = false; };
  }, [customList]);

  const jevOptions = [
    { id: 'typesafe', label: 'TypeSafe' },
    { id: 'openrouter', label: 'OpenRouter' },
    { id: 'vercel', label: 'Vercel AI Gateway' },
    ...jevCustom,
  ];
  const sourceLabel = jevOptions.find((o) => o.id === via)?.label
    ?? aiProviders.find((p) => p.id === via)?.label
    ?? via;

  useEffect(() => {
    let active = true;
    setSourceKeyExists(null);
    void invoke<boolean>('provider_api_key_exists', { provider: via })
      .then((exists) => { if (active) setSourceKeyExists(exists); })
      .catch(() => { if (active) setSourceKeyExists(false); });
    return () => { active = false; };
  }, [via]);

  const saveTypesafeKey = async (value: string) => {
    setKeyError('');
    try {
      await invoke(value.trim() ? 'provider_api_key_set' : 'provider_api_key_delete',
        value.trim() ? { provider: 'typesafe', apiKey: value.trim() } : { provider: 'typesafe' });
      setSourceKeyExists(Boolean(value.trim()));
      setTypesafeKeyInput('');
    } catch (error) {
      setKeyError(explainError(error).summary);
    }
  };

  const status = sourceKeyExists === null
    ? 'Checking…'
    : sourceKeyExists
      ? `On · using your ${sourceLabel} key.`
      : `Off · no ${sourceLabel} key is saved yet${via === 'typesafe' ? '' : '. Add it under API keys above'}.`;

  return (
    <Section title="Jev decisions">
      <p className="shell-hint">
        Optional. Faster agent routing and status decisions.
      </p>
      <SettingRow title="Answered by" detail="Select the service that powers Jev decisions.">
        <SelectField
          value={via}
          options={jevOptions}
          onChange={jevProvider.set}
          ariaLabel="Jev provider"
          renderIcon={(id) => (id === 'typesafe' ? null : providerIcon(id))}
        />
      </SettingRow>
      <SettingRow title="Key in use" detail={status}>
        {via === 'typesafe' && (
          <input
            type="password"
            value={typesafeKeyInput}
            onChange={(event) => setTypesafeKeyInput(event.target.value)}
            placeholder={sourceKeyExists ? 'TypeSafe key saved in OS keychain' : 'Paste your TypeSafe key'}
          />
        )}
      </SettingRow>
      {via === 'typesafe' && (
        <div className="settings-action-row">
          <button className="settings-primary" onClick={() => void saveTypesafeKey(typesafeKeyInput)} disabled={!typesafeKeyInput.trim()}>Save key</button>
          <button className="settings-secondary" onClick={() => void saveTypesafeKey('')} disabled={!sourceKeyExists}>Clear key</button>
          <button className="settings-link-button" onClick={() => openExternalUrl('https://console.typesafe.ai/')}>Get a key</button>
        </div>
      )}
      <SettingRow
        title="Let agents use Jev"
        detail={`Adds a jev_classify tool to coding agents.${agentUsage && agentUsage.calls > 0
          ? ` Used ${agentUsage.calls} time${agentUsage.calls === 1 ? '' : 's'} (${agentUsage.inputTokens.toLocaleString()} tokens).`
          : ''}`}
      >
        <Toggle label="Let agents use Jev" checked={agentTool} onChange={jevAgentTool.set} />
      </SettingRow>
      {keyError && <p className="shell-hint">{keyError}</p>}
    </Section>
  );
}

/**
 * Settings > AI Providers > Custom providers. Any OpenAI-compatible API: a
 * name, its address and a key. Once saved it joins every provider picker
 * (chat, completion, dictation, image and video, realtime voice), and its
 * models are always the live list its key returns.
 */
function CustomProvidersSection() {
  const list = useStore(customProviders) as CustomProvider[];
  const [editing, setEditing] = useState<CustomProvider | 'new' | null>(null);
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<ExplainedError | null>(null);
  const [models, setModels] = useState<Record<string, { count?: number; error?: ExplainedError; loading?: boolean }>>({});

  const refresh = useCallback(async (id: string) => {
    setModels((m) => ({ ...m, [id]: { ...m[id], loading: true } }));
    try {
      const found = await listProviderModels(id as AiProviderId);
      setModels((m) => ({ ...m, [id]: { count: found.length } }));
    } catch (error) {
      setModels((m) => ({ ...m, [id]: { error: explainError(error) } }));
    }
  }, []);

  // Live on open: every provider's list is fetched fresh, so a model the
  // provider added since last time is there without any manual step.
  useEffect(() => {
    for (const provider of list) void refresh(provider.id);
  }, [list, refresh]);

  const open = (target: CustomProvider | 'new') => {
    setEditing(target);
    setName(target === 'new' ? '' : target.name);
    setBaseUrl(target === 'new' ? '' : target.baseUrl);
    setApiKey('');
    setFormError(null);
  };

  const save = async () => {
    setBusy(true);
    setFormError(null);
    try {
      const saved = await saveCustomProvider({
        id: editing && editing !== 'new' ? editing.id : undefined,
        name,
        baseUrl,
        apiKey,
      });
      setEditing(null);
      void refresh(saved.id);
    } catch (error) {
      setFormError(explainError(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (provider: CustomProvider) => {
    try {
      await deleteCustomProvider(provider.id);
    } catch (error) {
      setFormError(explainError(error));
    }
  };

  return (
    <Section title="Custom providers">
      <p className="shell-hint">
        Any OpenAI-compatible endpoint. Keys are encrypted.
      </p>
      {list.length > 0 && (
        <ul className="custom-provider-list">
          {list.map((provider) => {
            const state = models[provider.id];
            return (
              <li key={provider.id} className="custom-provider-row">
                <span className="custom-provider-mark">
                  <ProviderBrandMark id={provider.id} label={provider.name} />
                </span>
                <span className="custom-provider-text">
                  <strong>{provider.name}</strong>
                  <span className="custom-provider-url">{provider.baseUrl}</span>
                  <span className={`custom-provider-status${state?.error ? ' bad' : ''}`}>
                    {state?.loading
                      ? 'Checking models…'
                      : state?.error
                        ? `${state.error.summary}${state.error.nextStep ? ` ${state.error.nextStep}` : ''}`
                        : state?.count !== undefined
                          ? `${state.count} model${state.count === 1 ? '' : 's'} available`
                          : ''}
                  </span>
                </span>
                <span className="custom-provider-actions">
                  <button className="settings-secondary" onClick={() => void refresh(provider.id)} disabled={state?.loading}>Refresh</button>
                  <button className="settings-secondary" onClick={() => open(provider)}>Edit</button>
                  <button className="settings-danger" onClick={() => void remove(provider)}>Remove</button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {editing ? (
        <>
          <SettingRow title="Name">
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. My Proxy" />
          </SettingRow>
          <SettingRow title="API address" detail="Usually ends in /v1.">
            <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1" />
          </SettingRow>
          <SettingRow title="API key" detail={editing === 'new' ? undefined : 'Leave blank to keep the saved key.'}>
            <input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={editing === 'new' ? 'sk-...' : 'Key saved in OS keychain'} />
          </SettingRow>
          {formError && (
            <p className="shell-hint custom-provider-error">
              {formError.summary}
              {formError.nextStep ? ` ${formError.nextStep}` : ''}
            </p>
          )}
          <div className="settings-action-row">
            <button
              className="settings-primary"
              onClick={() => void save()}
              disabled={busy || !name.trim() || !baseUrl.trim() || (editing === 'new' && !apiKey.trim())}
            >
              {busy ? 'Saving…' : editing === 'new' ? 'Add provider' : 'Save changes'}
            </button>
            <button className="settings-secondary" onClick={() => setEditing(null)} disabled={busy}>Cancel</button>
          </div>
        </>
      ) : (
        <div className="settings-action-row">
          <button className="settings-primary" onClick={() => open('new')}>Add custom provider</button>
        </div>
      )}
    </Section>
  );
}

/**
 * Settings > AI Providers > Image & video generation. Generation tries the
 * ChatGPT plan first for images, then every provider with a key; this picks
 * which one goes first, per-provider models, and the two media-only keys.
 */
function MediaGenerationSection() {
  const settings = useStore(mediaGeneration) as MediaGenerationSettings;
  const [keys, setKeys] = useState<Record<string, boolean>>({});
  const [keyInput, setKeyInput] = useState<Record<string, string>>({});
  const [keyError, setKeyError] = useState('');
  const keyProviders = MEDIA_PROVIDERS.filter((p) => p.keyUrl);

  useEffect(() => {
    let live = true;
    void Promise.all(keyProviders.map(async (p) => [p.id, await invoke<boolean>('provider_api_key_exists', { provider: p.id }).catch(() => false)] as const))
      .then((entries) => { if (live) setKeys(Object.fromEntries(entries)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (patch: Partial<MediaGenerationSettings>) => mediaGeneration.set({ ...settings, ...patch });

  // Live models for the picked providers, offered as suggestions. Read again
  // when a pick or a saved key changes, and on focus while there is no list (a
  // key may have been saved elsewhere); a failure is shown, never kept as a list.
  const [mediaModelRefresh, setMediaModelRefresh] = useState(0);
  const [liveMediaModels, setLiveMediaModels] = useState<Record<string, MediaModel[]>>({});
  const [mediaModelErrors, setMediaModelErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    for (const [kind, id] of [['image', settings.imageProvider], ['video', settings.videoProvider]] as const) {
      if (id === 'auto' || id === 'chatgpt') continue;
      const slot = `${kind}:${id}`;
      const request: Promise<MediaModel[]> = id.startsWith('custom-')
        ? listProviderModels(id as AiProviderId)
        : listMediaModels(id, kind);
      void request
        .then((found) => {
          if (!live) return;
          setLiveMediaModels((current) => ({ ...current, [slot]: found }));
          setMediaModelErrors((current) => ({ ...current, [slot]: '' }));
        })
        .catch((error) => {
          if (!live) return;
          const missingKey = String(error).includes('not_configured');
          setMediaModelErrors((current) => ({ ...current, [slot]: missingKey ? 'Save an API key to see its models.' : 'Could not load the live model list.' }));
        });
    }
    return () => { live = false; };
  }, [settings.imageProvider, settings.videoProvider, keys, mediaModelRefresh]);

  const saveKey = async (provider: string, value: string) => {
    setKeyError('');
    try {
      await invoke(value.trim() ? 'provider_api_key_set' : 'provider_api_key_delete', value.trim() ? { provider, apiKey: value.trim() } : { provider });
      setKeys((current) => ({ ...current, [provider]: Boolean(value.trim()) }));
      setKeyInput((current) => ({ ...current, [provider]: '' }));
    } catch (error) {
      setKeyError(String(error ?? 'could not save the key'));
    }
  };

  const providerRow = (kind: MediaKind) => {
    const field = kind === 'video' ? 'videoProvider' : 'imageProvider';
    const modelsField = kind === 'video' ? 'videoModels' : 'imageModels';
    const chosen = settings[field];
    const custom = aiProviders.filter((p) => p.custom);
    const options = [
      { id: 'auto', label: kind === 'image' ? 'Auto (ChatGPT plan first)' : 'Auto (first with a key)' },
      ...MEDIA_PROVIDERS.filter((p) => (kind === 'video' ? p.video : p.image)).map((p) => ({ id: p.id, label: p.label })),
      // A custom provider is used only when picked here, and needs a model.
      ...custom.map((p) => ({ id: p.id, label: p.label })),
    ];
    const customDef = custom.find((p) => p.id === chosen);
    const info = MEDIA_PROVIDERS.find((p) => p.id === chosen)
      ?? (customDef ? { id: customDef.id, label: customDef.label, image: true, video: true } as MediaProviderInfo : undefined);
    const fallback = kind === 'video' ? info?.videoDefault : info?.imageDefault;
    const slot = `${kind}:${chosen}`;
    const modelDetail = customDef
      ? `Required: the ${kind} model id on ${customDef.label}. Suggestions come from its live list.`
      : 'Leave blank for the default. Suggestions come from the live list.';
    return (
      <>
        <SettingRow title={kind === 'video' ? 'Video provider' : 'Image provider'} detail="Tried first. Others with a key are the fallback.">
          <SelectField value={chosen} options={options} onChange={(value) => update({ [field]: value } as Partial<MediaGenerationSettings>)}
            ariaLabel={`${kind} provider`} renderIcon={(id) => id === 'auto' ? null : providerIcon(id)} />
        </SettingRow>
        {info && info.id !== 'chatgpt' && (
          <SettingRow
            title={kind === 'video' ? 'Video model' : 'Image model'}
            detail={mediaModelErrors[slot] ? `${modelDetail} ${mediaModelErrors[slot]}` : modelDetail}
          >
            <input
              type="text"
              list={`media-models-${kind}-${info.id}`}
              onFocus={() => { if (!liveMediaModels[slot]?.length) setMediaModelRefresh((n) => n + 1); }}
              value={settings[modelsField][info.id] ?? ''}
              placeholder={fallback ?? (kind === 'video' ? 'e.g. sora-2' : 'e.g. gpt-image-1')}
              onChange={(event) => update({ [modelsField]: { ...settings[modelsField], [info.id]: event.target.value } } as Partial<MediaGenerationSettings>)}
            />
            <datalist id={`media-models-${kind}-${info.id}`}>
              {(liveMediaModels[slot] ?? []).map((m) => <option key={m.id} value={m.id} label={m.label} />)}
            </datalist>
          </SettingRow>
        )}
      </>
    );
  };

  return (
    <Section title="Image & video generation">
      <p className="shell-hint">
        Uses your ChatGPT plan or API keys. Saved in the project&apos;s generations folder.
      </p>
      {providerRow('image')}
      {providerRow('video')}
      {keyProviders.map((p) => (
        <SettingRow
          key={p.id}
          title={<span className="settings-provider-key-label">
            <span className="sselect-icon" aria-hidden="true"><ProviderBrandMark id={p.id} label={p.label} /></span>
            {p.label} API key
          </span>}
          searchKey={settingsSearchKey(`${p.label} API key`)}
          detail={keys[p.id] ? 'Saved' : 'Not saved'}
        >
          <div className="settings-provider-key-control">
            <input
              type="password"
              value={keyInput[p.id] ?? ''}
              placeholder={keys[p.id] ? 'Key saved in OS keychain' : 'Paste key'}
              onChange={(event) => setKeyInput((current) => ({ ...current, [p.id]: event.target.value }))}
              onKeyDown={(event) => { if (event.key === 'Enter') void saveKey(p.id, keyInput[p.id] ?? ''); }}
            />
            <div className="settings-provider-key-actions">
              <button className="settings-primary" onClick={() => void saveKey(p.id, keyInput[p.id] ?? '')} disabled={!(keyInput[p.id] ?? '').trim()}>Save key</button>
              <button className="settings-secondary" onClick={() => void saveKey(p.id, '')} disabled={!keys[p.id]}>Clear key</button>
              <button className="settings-link-button" onClick={() => openExternalUrl(p.keyUrl!)}>Get a {p.label} key</button>
            </div>
          </div>
        </SettingRow>
      ))}
      {keyError && <p className="shell-hint">{keyError}</p>}
    </Section>
  );
}

/**
 * Settings > MCP: the tool servers every agent is given.
 *
 * Spacron's own server and the Playwright one are shown but not editable here
 * — they are owned by the app and by the Browser tools setting respectively.
 * Everything below them is the user's list (typed in, or installed from the
 * catalog), written into each CLI's own config file as soon as it changes. See `services/mcp-servers.ts`
 * for the dialects and the namespace rule that makes removal safe.
 */
export function McpSettingsPane() {
  const servers = useStore(mcpServers);
  const browserOn = useStore(agentPreviewBrowser);
  const oauthRev = useStore(mcpOAuthRevision);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<McpServer | null>(null);
  const [headersText, setHeadersText] = useState('');
  const [argsText, setArgsText] = useState('');
  const [envText, setEnvText] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [signedIn, setSignedIn] = useState<Record<string, boolean>>({});
  const [oauthPending, setOauthPending] = useState<{ id: string; kind: 'signing-in' | 'client' } | null>(null);
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthErrors, setOauthErrors] = useState<Record<string, string>>({});

  const oauthKeyList = useMemo(
    () => Array.from(new Set(servers.filter((s) => supportsOAuthSignIn(s)).map((s) => serverKey(s)))).sort(),
    [servers],
  );
  const oauthKeysSignature = oauthKeyList.join('\n');

  const refreshOAuthStatus = useCallback(async () => {
    const keys = oauthKeysSignature ? oauthKeysSignature.split('\n') : [];
    if (!keys.length) {
      setSignedIn({});
      return;
    }
    try {
      setSignedIn(await invoke<Record<string, boolean>>('mcp_oauth_status', { keys }));
    } catch {
      // Not in the desktop app (browser build): nobody is signed in.
    }
  }, [oauthKeysSignature]);

  useEffect(() => {
    void refreshOAuthStatus();
  }, [refreshOAuthStatus, oauthRev]);

  const setOauthError = (id: string, message: string | null) =>
    setOauthErrors((current) => {
      const next = { ...current };
      if (message) next[id] = message;
      else delete next[id];
      return next;
    });

  const save = (next: McpServer[]) => mcpServers.set(next);
  const closeForm = () => {
    setEditingId(null);
    setDraft(null);
    setHeadersText('');
    setArgsText('');
    setEnvText('');
    setError('');
    setSubmitting(false);
  };
  const startAdd = () => {
    setEditingId('new');
    setDraft({ id: `mcp-${Date.now().toString(36)}`, name: '', transport: 'http', url: '', enabled: true });
    setHeadersText('');
    setArgsText('');
    setEnvText('');
    setError('');
  };
  const startEdit = (server: McpServer) => {
    setEditingId(server.id);
    setDraft({ ...server });
    setHeadersText(formatPairs(server.headers, ':'));
    setArgsText((server.args ?? []).join('\n'));
    setEnvText(formatPairs(server.env, '='));
    setError('');
  };

  const startSignIn = async (server: McpServer, client?: { id: string; secret: string }) => {
    if (server.transport === 'stdio' || !server.url?.trim()) return;
    setOauthError(server.id, null);
    setOauthPending({ id: server.id, kind: 'signing-in' });
    let askClient = false;
    try {
      await invoke('mcp_oauth_sign_in', {
        key: serverKey(server),
        url: server.url.trim(),
        name: server.name,
        clientId: client?.id.trim() || null,
        clientSecret: client?.secret.trim() || null,
        scopes: catalogOAuthScopes(server),
      });
      save(markServerSignedIn(get(mcpServers), server.id));
      notifyMcpOAuthChanged();
    } catch (e) {
      const message = String(e);
      if (isNeedsOAuthClient(message)) {
        askClient = true;
        setOauthClientId('');
        setOauthClientSecret('');
      } else if (!isQuietOAuthFailure(message)) {
        setOauthError(server.id, formatOAuthError(e));
      }
    } finally {
      setOauthPending((pending) =>
        pending?.id === server.id ? (askClient ? { id: server.id, kind: 'client' } : null) : pending,
      );
    }
  };

  const cancelSignIn = (server: McpServer) => {
    void invoke('mcp_oauth_cancel', { key: serverKey(server) }).catch(() => {});
    setOauthPending((pending) => (pending?.id === server.id ? null : pending));
  };

  const signOut = async (server: McpServer) => {
    setOauthError(server.id, null);
    try {
      await invoke('mcp_oauth_sign_out', { key: serverKey(server) });
    } catch (e) {
      setOauthError(server.id, formatOAuthError(e));
    } finally {
      notifyMcpOAuthChanged();
    }
  };

  const submitOAuthClient = (server: McpServer) => {
    if (!oauthClientId.trim()) return;
    void startSignIn(server, { id: oauthClientId, secret: oauthClientSecret });
  };

  const submit = async () => {
    if (!draft || submitting) return;
    // The text fields become structured values only here, so a half-typed
    // header line never reaches a config file.
    const parsedHeaders = draft.transport === 'stdio' ? undefined : parsePairs(headersText, ':');
    const candidate: McpServer = {
      ...draft,
      name: draft.name.trim(),
      url: draft.transport === 'stdio' ? undefined : draft.url?.trim(),
      headers: parsedHeaders && Object.keys(parsedHeaders).length ? parsedHeaders : undefined,
      command: draft.transport === 'stdio' ? draft.command?.trim() : undefined,
      args: draft.transport === 'stdio' ? parseLines(argsText) : undefined,
      env: draft.transport === 'stdio' ? parsePairs(envText, '=') : undefined,
      onDemand: draft.transport === 'stdio' ? Boolean(draft.onDemand) : undefined,
    };
    const current = get(mcpServers);
    const problem = validateServer(candidate, current);
    if (problem) { setError(problem); return; }

    const previous = editingId === 'new' ? undefined : current.find((s) => s.id === candidate.id);
    const { server, revokeKey, shouldProbeSignIn } = reconcileEditedServerOAuth(previous, candidate);

    if (revokeKey) {
      void invoke('mcp_oauth_sign_out', { key: revokeKey }).catch(() => {}).finally(() => notifyMcpOAuthChanged());
    }

    let needsSignIn = false;
    if (shouldProbeSignIn && server.url) {
      setSubmitting(true);
      try {
        needsSignIn = await invoke<boolean>('mcp_oauth_needs_sign_in', { url: server.url }).catch(() => false);
      } finally {
        setSubmitting(false);
      }
    }

    const latest = get(mcpServers);
    save(editingId === 'new' ? [...latest, server] : latest.map((s) => (s.id === server.id ? server : s)));
    closeForm();

    if (needsSignIn) {
      void startSignIn(server);
    }
  };
  const remote = draft?.transport !== 'stdio';

  return (
    <>
      <Section title="Plugins">
        <McpCatalog
          onOpenUrl={openExternalUrl}
          onAddCustomServer={() => {
            startAdd();
            requestAnimationFrame(() =>
              document.querySelector('[data-settings-section="your-servers"]')?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
            );
          }}
        />
      </Section>

      <Section title="Your servers">
        {servers.length > 0 && (
          <div className="agent-list">
            {servers.map((server) => {
              const problem = validateServer(server, servers);
              const key = serverKey(server);
              const canSignIn = supportsOAuthSignIn(server);
              const isSignedIn = !!server.oauth && !!signedIn[key];
              const isSigningIn = oauthPending?.id === server.id && oauthPending.kind === 'signing-in';
              const askingClient = oauthPending?.id === server.id && oauthPending.kind === 'client';
              const rowError = oauthErrors[server.id];
              return (
                <div className="mcp-server-item" key={server.id}>
                  <div className="agent-row">
                    <div className="agent-meta">
                      <div className="agent-name-row mcp-server-name-row">
                        <ServerIcon server={server} />
                        <span className="agent-name">{server.name || 'Unnamed server'}</span>
                        <span className="mcp-catalog-badge">
                          {server.transport === 'stdio' ? 'Local' : server.transport.toUpperCase()}
                        </span>
                        {server.transport === 'stdio' && server.onDemand && (
                          <span className="mcp-catalog-badge">On-demand</span>
                        )}
                        {isSignedIn && (
                          <span className="agents-row-badge" data-tone="ready">Signed in</span>
                        )}
                        {!isSignedIn && server.oauth && (
                          <span className="mcp-catalog-badge">Not signed in</span>
                        )}
                      </div>
                      <small className="shell-hint">
                        {isSigningIn
                          ? 'Finish signing in in your browser…'
                          : server.transport === 'stdio'
                            ? [server.command, ...(server.args ?? [])].filter(Boolean).join(' ')
                            : server.url}
                      </small>
                      {problem && <small className="shell-hint mcp-server-problem">{problem}</small>}
                      {headersLostOnCodex(server) && (
                        <small className="shell-hint">
                          Codex does not support request headers; other agents will receive them.
                        </small>
                      )}
                    </div>
                    {isSigningIn ? (
                      <button type="button" className="settings-secondary" onClick={() => cancelSignIn(server)}>
                        Cancel
                      </button>
                    ) : isSignedIn ? (
                      <button type="button" className="settings-secondary" onClick={() => void signOut(server)}>
                        Sign out
                      </button>
                    ) : canSignIn ? (
                      <button
                        type="button"
                        className="settings-secondary"
                        disabled={oauthPending?.kind === 'signing-in'}
                        onClick={() => void startSignIn(server)}
                      >
                        Sign in
                      </button>
                    ) : null}
                    <Toggle
                      label={`Toggle the ${server.name} server`}
                      checked={server.enabled}
                      onChange={(on) => save(servers.map((s) => (s.id === server.id ? { ...s, enabled: on } : s)))}
                    />
                    <button type="button" className="settings-secondary" onClick={() => startEdit(server)}>Edit</button>
                    <button
                      type="button"
                      className="agent-remove"
                      onClick={() => {
                        if (oauthPending?.id === server.id) cancelSignIn(server);
                        save(servers.filter((s) => s.id !== server.id));
                        if (!server.catalogId && server.oauth) {
                          void invoke('mcp_oauth_sign_out', { key }).catch(() => {}).finally(() => notifyMcpOAuthChanged());
                        }
                        if (editingId === server.id) closeForm();
                      }}
                      aria-label={`Remove ${server.name}`}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 6h18M8 6V4h8v2m-1 0v14H9V6"/></svg>
                    </button>
                  </div>
                  {askingClient && (
                    <div className="mcp-server-oauth-panel">
                      <p className="mcp-catalog-panel-label">
                        {server.name} does not support automatic app registration. Paste an OAuth client ID
                        (and client secret if required) to sign in.
                      </p>
                      <div className="mcp-catalog-panel-row">
                        <input
                          aria-label="OAuth client ID"
                          value={oauthClientId}
                          autoFocus
                          placeholder="Client ID"
                          onChange={(event) => setOauthClientId(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') submitOAuthClient(server);
                            if (event.key === 'Escape') setOauthPending(null);
                          }}
                        />
                      </div>
                      <div className="mcp-catalog-panel-row mcp-catalog-panel-row-gap">
                        <input
                          aria-label="OAuth client secret"
                          type="password"
                          value={oauthClientSecret}
                          placeholder="Client secret (optional)"
                          onChange={(event) => setOauthClientSecret(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') submitOAuthClient(server);
                            if (event.key === 'Escape') setOauthPending(null);
                          }}
                        />
                        <button
                          type="button"
                          className="settings-primary"
                          disabled={!oauthClientId.trim()}
                          onClick={() => submitOAuthClient(server)}
                        >
                          Sign in
                        </button>
                        <button type="button" className="settings-secondary" onClick={() => setOauthPending(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                  {rowError && (
                    <div className="mcp-server-oauth-panel">
                      <p className="mcp-catalog-error">{rowError}</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {draft ? (
          <div className="agent-add-container">
            <h4 className="agent-add-title">{editingId === 'new' ? 'Add a server' : `Edit ${draft.name || 'server'}`}</h4>
            <input
              className="agent-input"
              type="text"
              placeholder="Name (e.g. Linear)"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              maxLength={60}
            />
            <div className="settings-action-row" style={{ marginTop: '8px' }}>
              {(['http', 'sse', 'stdio'] as const).map((transport) => (
                <button
                  key={transport}
                  type="button"
                  className={draft.transport === transport ? 'settings-primary' : 'settings-secondary'}
                  onClick={() => setDraft({ ...draft, transport })}
                >
                  {transport === 'http' ? 'Remote (HTTP)' : transport === 'sse' ? 'Remote (SSE)' : 'Local command'}
                </button>
              ))}
            </div>
            {remote ? (
              <>
                <input
                  className="agent-input mcp-field"
                  type="text"
                  placeholder="https://mcp.example.com/mcp"
                  value={draft.url ?? ''}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                />
                <textarea
                  className="agent-input mcp-textarea"
                  placeholder={'Headers, one per line (optional):\nAuthorization: Bearer your-token'}
                  value={headersText}
                  onChange={(e) => setHeadersText(e.target.value)}
                  rows={3}
                />
                <small className="shell-hint mcp-oauth-hint">
                  Leave headers blank for servers that use browser sign-in (OAuth) — Spacron will detect it automatically.
                </small>
              </>
            ) : (
              <>
                <input
                  className="agent-input mcp-field"
                  type="text"
                  placeholder="Command (e.g. npx)"
                  value={draft.command ?? ''}
                  onChange={(e) => setDraft({ ...draft, command: e.target.value })}
                />
                <textarea
                  className="agent-input mcp-textarea"
                  placeholder={'Arguments, one per line (optional):\n-y\n@some/mcp-server'}
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  rows={3}
                />
                <textarea
                  className="agent-input mcp-textarea"
                  placeholder={'Environment, one per line (optional):\nAPI_TOKEN=your-token'}
                  value={envText}
                  onChange={(e) => setEnvText(e.target.value)}
                  rows={2}
                />
                <label className="shell-hint" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(draft.onDemand)}
                    onChange={(e) => setDraft({ ...draft, onDemand: e.target.checked })}
                  />
                  <span>Start on demand (lazy) — spawns only on first tool call and shares one process across agents.</span>
                </label>
              </>
            )}
            {error && <p className="shell-hint mcp-server-problem">{error}</p>}
            <div className="settings-action-row">
              <button type="button" className="settings-primary" disabled={submitting} onClick={() => void submit()}>
                {submitting ? 'Checking…' : editingId === 'new' ? 'Add server' : 'Save server'}
              </button>
              <button type="button" className="settings-secondary" disabled={submitting} onClick={closeForm}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="settings-action-row">
            <button type="button" className="settings-primary" onClick={startAdd}>Add a server</button>
          </div>
        )}
      </Section>

      <Section title="New servers">
        <McpDiscover
          onOpenUrl={openExternalUrl}
          onAdd={(found) => {
            startEdit(found);
            setEditingId('new');
            requestAnimationFrame(() =>
              document.querySelector('[data-settings-section="your-servers"]')?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
            );
          }}
        />
      </Section>

      <Section title="Skills">
        <SharedSkills />
      </Section>

      <Section title="On and off">
        <McpControls />
      </Section>

      <Section title="Built in">
        <div className="agent-list">
          <div className="agent-row">
            <div className="agent-meta">
              <div className="agent-name-row"><span className="agent-name">Spacron</span></div>
              <small className="shell-hint">
                Inter-agent communication and emulator controls.
              </small>
            </div>
          </div>
          <div className="agent-row">
            <div className="agent-meta">
              <div className="agent-name-row"><span className="agent-name">In-app browser</span></div>
              <small className="shell-hint">
                Let agents inspect and control Spacron's browser.
              </small>
            </div>
            <Toggle
              label="Toggle in-app browser control"
              checked={browserOn}
              onChange={(on) => agentPreviewBrowser.set(on)}
            />
          </div>
        </div>
      </Section>
    </>
  );
}

function skillTitleCase(title: string): string {
  return title.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/**
 * Settings > Orchestrator: the brain's skills (built-in toggles plus the
 * user's own) and what it has learned about the user and project. Skills feed
 * `buildSkillsPrompt`; learned entries are the evolve.ts profile.
 */
function OrchestratorSettingsPane() {
  const disabled = useStore(orchestratorDisabledSkills);
  const customSkills = sanitizeCustomSkills(useStore(orchestratorCustomSkills));
  const learnedGlobal = useStore(globalOrchestratorProfile);
  const learnedByProject = useStore(orchestratorProfile);
  const projectId = useStore(activeProjectId);
  const learnedProject = projectId ? learnedByProject[projectId] ?? [] : [];
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [error, setError] = useState('');
  const [openSkillId, setOpenSkillId] = useState<string | null>(null);

  const toggleBuiltIn = (id: string, on: boolean) => {
    orchestratorDisabledSkills.set(on ? disabled.filter((item) => item !== id) : [...new Set([...disabled, id])]);
  };
  const saveSkills = (next: CustomSkill[]) => orchestratorCustomSkills.set(sanitizeCustomSkills(next));
  const resetForm = () => { setEditingId(null); setTitle(''); setInstructions(''); setError(''); };
  const submit = () => {
    const cleanTitle = title.trim();
    const cleanText = instructions.trim();
    if (!cleanTitle || !cleanText) { setError('Give the skill a name and some instructions.'); return; }
    if (editingId) {
      saveSkills(customSkills.map((skill) => (skill.id === editingId ? { ...skill, title: cleanTitle, instructions: cleanText } : skill)));
    } else {
      if (customSkills.length >= 12) { setError('You can have up to 12 skills. Remove one to add another.'); return; }
      saveSkills([...customSkills, { id: `skill-${Date.now().toString(36)}`, title: cleanTitle, instructions: cleanText, enabled: true }]);
    }
    resetForm();
  };
  const learned = [
    ...learnedGlobal.map((entry) => ({ entry, where: 'About you' })),
    ...learnedProject.map((entry) => ({ entry, where: 'This project' })),
  ];

  return (
    <>
      <Section title="Built-in skills">
        <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
          Core guidelines followed by the orchestrator on every turn.
        </p>
        {BRAIN_SKILLS.map((skill) => (
          <SkillRow
            key={skill.id}
            title={skillTitleCase(skill.title)}
            detail={skill.summary}
            expanded={openSkillId === skill.id}
            onToggleOpen={() => setOpenSkillId(openSkillId === skill.id ? null : skill.id)}
            body={
              <>
                <ul className="skill-rules">
                  {skill.rules.map((rule) => <li key={rule}>{rule}</li>)}
                </ul>
                <p className="skill-readonly-note">Built-in skills are read-only. Switch it off if you do not want it.</p>
              </>
            }
          >
            <Toggle
              label={`Toggle the ${skillTitleCase(skill.title)} skill`}
              checked={!disabled.includes(skill.id)}
              onChange={(on) => toggleBuiltIn(skill.id, on)}
            />
          </SkillRow>
        ))}
      </Section>

      <Section title="Your skills">
        <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
          Custom instructions for your stack, workflow, and coding style.
        </p>
        {customSkills.length > 0 && (
          <div className="agent-list">
            {customSkills.map((skill) => (
              <div className="agent-row" key={skill.id}>
                <button
                  type="button"
                  className="agent-meta skill-open-btn"
                  aria-expanded={openSkillId === skill.id}
                  onClick={() => setOpenSkillId(openSkillId === skill.id ? null : skill.id)}
                  title={openSkillId === skill.id ? 'Collapse' : 'Read the full skill'}
                >
                  <div className="agent-name-row">
                    <span className="agent-name">{skill.title}</span>
                    <SkillChevron open={openSkillId === skill.id} />
                  </div>
                  {openSkillId === skill.id ? (
                    <small className="shell-hint skill-full-text">{skill.instructions}</small>
                  ) : (
                    <small className="shell-hint">{skill.instructions.length > 140 ? `${skill.instructions.slice(0, 140)}…` : skill.instructions}</small>
                  )}
                </button>
                <Toggle
                  label={`Toggle the ${skill.title} skill`}
                  checked={skill.enabled}
                  onChange={(on) => saveSkills(customSkills.map((item) => (item.id === skill.id ? { ...item, enabled: on } : item)))}
                />
                <button type="button" className="settings-secondary" onClick={() => { setEditingId(skill.id); setTitle(skill.title); setInstructions(skill.instructions); setError(''); }}>
                  Edit
                </button>
                <button
                  type="button"
                  className="agent-remove"
                  onClick={() => { saveSkills(customSkills.filter((item) => item.id !== skill.id)); if (editingId === skill.id) resetForm(); }}
                  aria-label={`Remove ${skill.title}`}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 6h18M8 6V4h8v2m-1 0v14H9V6"/></svg>
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="agent-add-container">
          <h4 className="agent-add-title">{editingId ? 'Edit skill' : 'Add a skill'}</h4>
          <input
            className="agent-input"
            type="text"
            placeholder="Name (e.g. Our React conventions)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={60}
          />
          <textarea
            className="agent-input"
            placeholder={'Instructions, one per line. For example:\n- Use function components and hooks, never classes.\n- Put API calls in src/api, never inside components.\n- Run npm test before saying a change is done.'}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            maxLength={MAX_CUSTOM_SKILL_CHARS}
            rows={14}
            style={{ width: '100%', minHeight: '240px', marginTop: '8px', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5, boxSizing: 'border-box' }}
          />
          <div className="settings-action-row">
            <button type="button" className="settings-primary" onClick={submit}>{editingId ? 'Save skill' : 'Add skill'}</button>
            {editingId && <button type="button" className="settings-secondary" onClick={resetForm}>Cancel</button>}
          </div>
          {error && <p className="agent-error">{error}</p>}
        </div>
      </Section>

      <Section title="What it has learned">
        <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
          Preferences and project rules automatically learned from past conversations.
        </p>
        {learned.length === 0 ? (
          <p className="shell-hint">Nothing learned yet.</p>
        ) : (
          <div className="agent-list">
            {learned.map(({ entry, where }) => (
              <div className="agent-row" key={entry.id}>
                <div className="agent-meta">
                  <div className="agent-name-row">
                    <span className="agent-name">{entry.text}</span>
                  </div>
                  <small className="shell-hint">{where}{entry.uses >= FIRM_RULE_USES ? ' · firm rule' : ''}</small>
                </div>
                <button type="button" className="agent-remove" onClick={() => void removeProfileEntry(projectId, entry.id)} aria-label={`Forget: ${entry.text}`}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 6h18M8 6V4h8v2m-1 0v14H9V6"/></svg>
                </button>
              </div>
            ))}
          </div>
        )}
        {learned.length > 0 && (
          <div className="settings-action-row">
            <button type="button" className="settings-secondary" onClick={() => void clearLearnedProfile(projectId)}>Forget everything</button>
          </div>
        )}
      </Section>
    </>
  );
}

function ModelSelect({
  value,
  models,
  onChange,
  label,
  renderIcon,
}: {
  value: string;
  models: Pick<AiModelOption, 'id' | 'label' | 'supported' | 'supportReason'>[];
  onChange: (value: string) => void;
  label: string;
  renderIcon?: (id: string) => React.ReactNode;
}) {
  return (
    <StyledSelect
      value={value}
      options={models.map((m) => ({
        id: m.id,
        label: m.label,
        disabled: m.supported === false,
        disabledReason: m.supportReason,
      }))}
      onChange={onChange}
      ariaLabel={label}
      showSearch={true}
      renderIcon={renderIcon}
    />
  );
}

function ShortcutKeyInput({
  value,
  onChange,
  placeholder = 'Click & press keys…',
  allowClear = false,
  ariaLabel,
}: {
  value: string;
  onChange: (keys: string) => void;
  placeholder?: string;
  allowClear?: boolean;
  ariaLabel?: string;
}) {
  const [recording, setRecording] = useState(false);

  return (
    <input
      type="text"
      readOnly
      data-shortcut-recorder="true"
      className={`shortcut-recorder-input${recording ? ' recording' : ''}`}
      value={recording ? '' : (value ? formatShortcutLabel(value) : '')}
      placeholder={recording ? 'Press keys…' : placeholder}
      aria-label={ariaLabel}
      onFocus={() => setRecording(true)}
      onBlur={() => setRecording(false)}
      onKeyDown={(event) => {
        event.preventDefault();
        event.stopPropagation();

        if (event.key === 'Escape') {
          event.currentTarget.blur();
          return;
        }
        if (
          allowClear &&
          (event.key === 'Backspace' || event.key === 'Delete') &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.shiftKey
        ) {
          onChange('');
          event.currentTarget.blur();
          return;
        }

        const recorded = formatEventToShortcut(event);
        if (recorded) {
          onChange(recorded);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function ShortcutEditor({
  shortcuts,
  onUpdate,
  onDelete,
}: {
  shortcuts: KeyboardShortcut[];
  onUpdate: (id: string, keys: string) => void;
  onDelete: (id: string) => void;
}) {
  const grouped = useMemo(() => {
    const groups = new Map<string, KeyboardShortcut[]>();
    const actionCategoryById = new Map<string, string>(
      shortcutActions.map((a) => [a.id, a.category]),
    );
    for (const shortcut of shortcuts) {
      if (!shortcut) continue;
      const category = shortcut.id.startsWith('custom_')
        ? 'Custom Shortcuts'
        : actionCategoryById.get(shortcut.id) ?? 'General';
      groups.set(category, [...(groups.get(category) ?? []), shortcut]);
    }
    const order = new Map<string, number>(
      SHORTCUT_CATEGORY_ORDER.map((cat, index) => [cat, index]),
    );
    return [...groups.entries()].sort(
      ([a], [b]) => (order.get(a) ?? 99) - (order.get(b) ?? 99),
    );
  }, [shortcuts]);

  return (
    <div className="shortcut-groups">
      {grouped.map(([group, items]) => (
        <div className="shortcut-group" key={group}>
          <h4>{group}</h4>
          {items.map((shortcut) => {
            const defaultKeys = !shortcut.id.startsWith('custom_')
              ? getDefaultShortcutKeys(shortcut.id)
              : '';
            const isModified = Boolean(
              defaultKeys && shortcut.keys.toLowerCase() !== defaultKeys.toLowerCase(),
            );
            return (
              <div className="shortcut-row-container" key={shortcut.id}>
                <div className="shortcut-row">
                  <span className="shortcut-row-label">{shortcut.label}</span>
                  <div className="shortcut-row-controls">
                    <ShortcutKeyInput
                      value={shortcut.keys}
                      onChange={(keys) => onUpdate(shortcut.id, keys)}
                      ariaLabel={`Shortcut for ${shortcut.label}`}
                    />
                    {isModified && (
                      <button
                        type="button"
                        className="shortcut-reset-btn"
                        onClick={() => onUpdate(shortcut.id, defaultKeys)}
                        title={`Reset to ${formatShortcutLabel(defaultKeys)}`}
                      >
                        Reset
                      </button>
                    )}
                    {shortcut.id.startsWith('custom_') && (
                      <button
                        type="button"
                        className="settings-delete-btn"
                        onClick={() => onDelete(shortcut.id)}
                        title="Delete Custom Shortcut"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>
                {shortcut.id.startsWith('custom_') && shortcut.action && (
                  <div className="shortcut-custom-action">
                    Action: <code>{shortcutActions.find((a) => a.id === shortcut.action)?.label ?? shortcut.action}</code>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The same pin the Chat picker shows, so either place can star an agent. */
function FavouriteStar({ command, name }: { command: string; name: string }) {
  const favourites = useStore(favouriteAgentCommands);
  const pinned = favourites.includes(command.trim().toLowerCase());
  return (
    <button
      type="button"
      onClick={() => toggleFavouriteAgent(command)}
      aria-pressed={pinned}
      aria-label={pinned ? `Unpin ${name}` : `Pin ${name} to the top of Chat`}
      title={pinned ? `Unpin ${name}` : `Pin ${name} to the top of Chat`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '26px',
        height: '26px',
        padding: 0,
        border: 0,
        borderRadius: '6px',
        background: 'transparent',
        color: pinned ? 'var(--accent)' : 'var(--text-tertiary)',
        cursor: 'pointer',
        opacity: pinned ? 1 : 0.7,
      }}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path
          d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"
          fill={pinned ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

/**
 * Managed agent binary installs: lists ACP registry agents that have a binary
 * distribution for this platform, shows install status, and offers one-click
 * install with sha256 verification — matching T3 Code's registry-managed installs.
 */
function ManagedAgentInstalls() {
  const [statuses, setStatuses] = useState<Map<string, AgentBinaryStatus>>(new Map());
  const [agentEntries, setAgentEntries] = useState<Array<{ agent: AcpRegistryAgent; binary: any }>>([]);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [note, setNote] = useState<string>('');

  useEffect(() => {
    void fetchAcpRegistry().then((agents) => {
      const next: Array<{ agent: AcpRegistryAgent; binary: any }> = [];
      for (const agent of agents) {
        const binary = agent.distribution.find((d: any) => d.kind === 'binary');
        if (binary) next.push({ agent, binary });
      }
      setAgentEntries(next);
      for (const { agent } of next) {
        void agentBinaryStatus(agent.id, agent.version).then((status) => {
          if (!status) return;
          setStatuses((prev) => new Map(prev).set(agent.id, status));
        });
      }
    }).catch(() => {});
  }, []);

  async function install(agent: AcpRegistryAgent, binary: any) {
    setBusy((prev) => new Set(prev).add(agent.id));
    setNote('');
    try {
      const url = binary.kind === 'binary' ? binary.url : '';
      const sha256 = binary.sha256 ?? '';
      const cmd = binary.cmd ?? binary.command ?? 'agent';
      const next = await agentBinaryInstall(agent.id, agent.version, url, sha256, cmd);
      setStatuses((prev) => new Map(prev).set(agent.id, next));
      const installedPath = next.path;
      if (installedPath) {
        void import('$lib/stores/acpRegistry').then(({ setAcpCommandOverride }) => {
          setAcpCommandOverride(agent.id, installedPath);
        });
        setNote(`Installed ${agent.name} v${agent.version}. Chat will launch ${installedPath}.`);
      } else {
        setNote(`Installed ${agent.name} v${agent.version}.`);
      }
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy((prev) => { const next = new Set(prev); next.delete(agent.id); return next; });
    }
  }

  if (agentEntries.length === 0) {
    return (
      <div className="agent-list" style={{ padding: '8px 0' }}>
        <p className="shell-hint">No managed binary installs available for this platform.</p>
      </div>
    );
  }

  return (
    <div className="agent-list">
      {agentEntries.map(({ agent, binary }) => {
        const status = statuses.get(agent.id);
        const installed = status?.installed === true;
        const detail = !status
          ? 'Checking install status…'
          : installed
            ? `v${status.version} · ${status.path ?? ''}`
            : status.supported
              ? `Not installed · v${agent.version}`
              : 'No binary for this platform';
        return (
          <div className="agent-row" key={agent.id}>
            <span className="agent-row-icon" aria-hidden="true">
              <AgentBrandMark command={binary.cmd ?? agent.id} name={agent.name} />
            </span>
            <div className="agent-meta">
              <div className="agent-name-row"><span className="agent-name">{agent.name}</span></div>
              <div className="agent-cmd">{binary.cmd ?? agent.id} · v{agent.version}</div>
              <span className="shell-hint">{agent.description}</span>
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              {note && <span className="shell-hint" style={{ maxWidth: '320px' }}>{note}</span>}
              <button
                className="agent-add-btn"
                type="button"
                onClick={() => void install(agent, binary)}
                disabled={busy.has(agent.id) || !status?.supported || installed}
              >
                {busy.has(agent.id) ? 'Installing…' : installed ? 'Reinstall' : 'Install'}
              </button>
            </div>
            <span className="shell-hint" style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px', display: 'block' }}>
              {detail}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Idle CLI auto-update toggle, live model catalogue refresh, and custom model
 * slugs per agent CLI (T3 Code-style dynamic models).
 */
function DynamicModelsAndIdleUpdatesSection() {
  const autoUpdateOnIdle = useStore(agentAutoUpdateOnIdle);
  const bgAutoCompact = useStore(backgroundAutoCompact);
  const customMap = useStore(customAgentModels);
  const usage = useStore(usageState);
  const updates = useStore(agentUpdates);

  const [selectedCommand, setSelectedCommand] = useState('claude');
  const [slugInput, setSlugInput] = useState('');
  const [labelInput, setLabelInput] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState('');
  const [slugError, setSlugError] = useState('');

  const agentOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: DropdownOption[] = [];
    for (const def of STRUCTURED_AGENT_DEFS) {
      seen.add(def.command);
      options.push({ value: def.command, label: def.name });
    }
    for (const detected of usage.detected) {
      if (!detected.command || seen.has(detected.command)) continue;
      seen.add(detected.command);
      options.push({ value: detected.command, label: detected.name || detected.command });
    }
    return options;
  }, [usage.detected]);

  const savedRows = useMemo(
    () => Object.entries(customMap)
      .flatMap(([command, list]) => (list ?? []).map((entry) => ({
        command,
        agentName: agentOptions.find((o) => o.value === command)?.label ?? command,
        entry,
      }))),
    [customMap, agentOptions],
  );

  function handleAddCustomModel(event: React.FormEvent) {
    event.preventDefault();
    const normalized = normalizeCustomModelSlug(slugInput);
    if (!normalized) {
      setSlugError('Enter a valid model ID without spaces (for example, claude-opus-4-7[1m] or openrouter/model).');
      return;
    }
    const result = addCustomAgentModel(get(customAgentModels), selectedCommand, normalized, labelInput);
    if (!result) return;
    customAgentModels.set(result.next);
    setSlugInput('');
    setLabelInput('');
    setSlugError('');
    showToast(`Added custom model ${result.entry.id}`, 'success', 3000);
  }

  async function handleRefreshCatalogs() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshNote('');
    try {
      const installed = usage.detected.filter((d) => d.installed).map((d) => d.command);
      const targets = installed.length ? installed : STRUCTURED_AGENT_DEFS.map((d) => d.command);
      const refreshed = await refreshAllLiveAgentProviderModels(targets);
      setRefreshNote(
        refreshed > 0
          ? `Refreshed live models for ${refreshed} agent${refreshed === 1 ? '' : 's'}.`
          : 'Checked installed agents; no live model lists returned.',
      );
    } catch {
      setRefreshNote('Could not refresh live model lists right now.');
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <Section title="Updates & dynamic models">
      <SettingRow
        title="Auto-update agent CLIs when idle"
        detail={
          updates.lastAutoUpdated
            ? `Installs CLI updates when no terminals, active chats, or bots use that agent, then refreshes its models. Last auto-updated ${updates.lastAutoUpdated.name} to ${updates.lastAutoUpdated.to}.`
            : 'Installs CLI updates in the background when no terminals, active chats, or local bots use that agent, then refreshes its model list.'
        }
      >
        <Toggle
          label="Auto-update agent CLIs when idle"
          checked={autoUpdateOnIdle}
          onChange={agentAutoUpdateOnIdle.set}
        />
      </SettingRow>

      <SettingRow
        title="Auto-compact chats in background (80% context)"
        detail="Automatically compacts a structured chat in the background when a turn finishes at or above 80% of its context window."
      >
        <Toggle
          label="Auto-compact chats in background"
          checked={bgAutoCompact}
          onChange={backgroundAutoCompact.set}
        />
      </SettingRow>

      <SettingRow
        title="Live model catalogs"
        detail={refreshNote || 'Re-probe installed CLIs for newly released models right away.'}
      >
        <button
          type="button"
          className="settings-secondary"
          disabled={refreshing}
          onClick={() => void handleRefreshCatalogs()}
        >
          {refreshing ? 'Refreshing…' : 'Refresh all models'}
        </button>
      </SettingRow>

      <SettingRow
        title="Custom model slugs"
        detail="Add preview, gateway, or fine-tuned model IDs to any agent picker without waiting for a CLI update."
      >
        <form
          onSubmit={handleAddCustomModel}
          style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}
        >
          <Dropdown
            ariaLabel="Agent for custom model"
            value={selectedCommand}
            onChange={setSelectedCommand}
            options={agentOptions}
          />
          <input
            type="text"
            value={slugInput}
            onChange={(event) => {
              setSlugInput(event.target.value);
              if (slugError) setSlugError('');
            }}
            placeholder="Model ID (e.g. claude-opus-4-7[1m])"
            aria-label="Custom model ID"
            style={{ width: '210px', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--text-primary)' }}
          />
          <input
            type="text"
            value={labelInput}
            onChange={(event) => setLabelInput(event.target.value)}
            placeholder="Label (optional)"
            aria-label="Custom model label"
            style={{ width: '130px', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--text-primary)' }}
          />
          <button type="submit" className="settings-secondary">Add</button>
        </form>
      </SettingRow>

      {slugError && (
        <p className="shell-hint" style={{ marginTop: '-4px', color: 'var(--warning)' }}>
          {slugError}
        </p>
      )}

      {savedRows.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
          {savedRows.map(({ command, agentName, entry }) => (
            <div
              key={`${command}:${entry.id}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                padding: '6px 10px',
                borderRadius: '6px',
                background: 'var(--surface-2)',
                border: '1px solid var(--border)',
                fontSize: '12px',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <strong>{agentName}</strong> · <code>{entry.id}</code>
                {entry.label && entry.label !== entry.id ? ` (${entry.label})` : ''}
              </span>
              <button
                type="button"
                className="settings-secondary"
                style={{ padding: '2px 8px', fontSize: '11px' }}
                onClick={() => customAgentModels.update((map) => removeCustomAgentModel(map, command, entry.id))}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

/**
 * The CLI includes ACP. A managed installation also works without a CLI on PATH.
 */
function AntigravityRuntimeRow() {
  const updates = useStore(agentUpdates);
  const [status, setStatus] = useState<AntigravityRuntimeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    let current = true;
    void getAntigravityRuntimeStatus().then(value => { if (current) setStatus(value); });
    return () => { current = false; };
  }, [updates.lastCheckedAt]);

  async function install() {
    setBusy(true);
    setNote('');
    try {
      if (status?.installed) {
        const command = status.managed ? 'antigravity-runtime' : 'agy';
        await checkAgentUpdates(true);
        const info = get(agentUpdates).byCommand[command];
        if (info?.updateAvailable) await installAgentUpdate(command);
        else setNote(info?.latest ? 'Up to date.' : 'Could not verify the latest version.');
        return;
      }
      const next = await installAntigravityRuntime();
      setStatus(next);
      syncAntigravityLauncher(next);
      setNote(`Installed ${next.version}.`);
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const installed = status?.installed === true;
  const detail = status === null
    ? 'Checking for the installed runtime…'
    : installed
      ? `v${status.version} installed`
      : status.supported
        ? 'Not installed'
        : 'Google publishes no runtime for this platform';

  return (
    <SettingRow title="Antigravity runtime" detail={`Connects Spacron Chat to Antigravity. ${detail}`}>
      <div style={{ display: 'flex', gap: '12px', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        {note && <span className="shell-hint" style={{ maxWidth: '320px' }}>{note}</span>}
        <button
          className="agent-add-btn"
          type="button"
          onClick={() => void install()}
          disabled={busy || !status?.supported}
        >
          {busy ? 'Working…' : installed ? 'Check for updates' : 'Install runtime'}
        </button>
      </div>
    </SettingRow>
  );
}

/** What computer use needs on this computer's OS, beyond the switch. */
/** Only the Windows side reads what a button says before it is clicked. */
function computerUseSetupHint(): string {
  const platform = typeof navigator === 'undefined' ? '' : `${navigator.platform} ${navigator.userAgent}`.toLowerCase();
  if (platform.includes('mac')) return ' On macOS, allow Spacron under Screen Recording and Accessibility in System Settings > Privacy & Security.';
  if (platform.includes('linux')) return ' On Linux it needs xdotool, ImageMagick, x11-utils and the accessibility reader that spots payment buttons (sudo apt-get install -y xdotool imagemagick x11-utils python3-gi gir1.2-atspi-2.0); xprintidle is optional.';
  return '';
}

export default function SettingsModal({ active, onclose }: SettingsModalProps) {
  // Re-render when custom providers load or change: every provider picker
  // here reads `aiProviders`, which they are merged into.
  useStore(customProviders);
  // Seeded from the store so a caller can deep-link a section — the palette's
  // "Customize Theme…" opens straight onto Appearance instead of General.
  const [activeTab, setActiveTab] = useState<Tab>(
    () => useLayoutStore.getState().settingsInitialTab ?? 'general',
  );
  const requestedTab = useLayoutStore((state) => state.settingsInitialTab);
  useEffect(() => {
    if (active && requestedTab) setActiveTab(requestedTab);
  }, [active, requestedTab]);
  const [settingsQuery, setSettingsQuery] = useState('');

  const allProjectsMap = useStore(projects);
  const rawWorkspaces = useStore(recentWorkspaces);
  const activeProjId = useStore(activeProjectId);
  const allProjectConfigs = useStore(allProjectSettings);
  const openProjectList = useMemo(() => {
    const list: Project[] = Array.from(allProjectsMap.values());
    const seenPaths = new Set(list.map((p) => normalizeProjectPath(p.root_path)));

    for (const ws of rawWorkspaces) {
      const candidatePaths = [
        ...(ws.project_paths || []),
        ...(ws.active_project_path ? [ws.active_project_path] : []),
      ];
      for (const pPath of candidatePaths) {
        if (!pPath) continue;
        const norm = normalizeProjectPath(pPath);
        if (!seenPaths.has(norm)) {
          seenPaths.add(norm);
          const name = pPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || pPath;
          list.push({
            id: pPath,
            name,
            root_path: pPath,
            state: { open_files: [], active_file: null, last_modified: '' },
          });
        }
      }
    }
    return list;
  }, [allProjectsMap, rawWorkspaces]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);

  const currentSelectedProj = useMemo(() => {
    if (selectedProjectId) {
      const match = openProjectList.find(
        (p) =>
          p.id === selectedProjectId ||
          normalizeProjectPath(p.root_path) === normalizeProjectPath(selectedProjectId)
      );
      if (match) return match;
    }
    if (activeProjId) {
      const match = openProjectList.find(
        (p) =>
          p.id === activeProjId ||
          normalizeProjectPath(p.root_path) === normalizeProjectPath(activeProjId)
      );
      if (match) return match;
    }
    return openProjectList[0] || null;
  }, [selectedProjectId, activeProjId, openProjectList]);

  const roster = useMemo(() => getAgentRoster(), []);
  const activeScSettings = useMemo(() => {
    return currentSelectedProj
      ? projectConfigFor(allProjectConfigs, currentSelectedProj.root_path, currentSelectedProj.id).sourceControl
      : DEFAULT_SOURCE_CONTROL_SETTINGS;
  }, [currentSelectedProj, allProjectConfigs]);

  const [scAgentModels, setScAgentModels] = useState<AgentProviderModel[]>([]);
  const [scLoadingModels, setScLoadingModels] = useState(false);

  useEffect(() => {
    const agentCmd = activeScSettings.defaultCommitAgent || 'codex';
    let active = true;
    setScLoadingModels(true);
    loadLiveAgentProviderModels(agentCmd)
      .then((models) => {
        if (active) setScAgentModels(models || []);
      })
      .catch(() => {
        if (active) setScAgentModels([]);
      })
      .finally(() => {
        if (active) setScLoadingModels(false);
      });
    return () => {
      active = false;
    };
  }, [activeScSettings.defaultCommitAgent]);

  const commitAgentOptions: DropdownOption[] = useMemo(
    () => roster.map((agent) => ({ value: agent.command, label: agent.name })),
    [roster]
  );

  const commitModelOptions: DropdownOption[] = useMemo(
    () => [
      { value: '', label: 'Default Model' },
      ...scAgentModels.map((m) => ({ value: m.id, label: m.label || m.id })),
    ],
    [scAgentModels]
  );

  const updateScSettings = useCallback(
    (patch: Partial<ProjectSourceControlSettings>) => {
      if (currentSelectedProj) {
        updateProjectConfigFor(currentSelectedProj.root_path, { sourceControl: patch });
      } else {
        updateProjectConfig('__default__', { sourceControl: { ...getProjectConfig('__default__').sourceControl, ...patch } });
      }
    },
    [currentSelectedProj]
  );

  useEffect(() => {
    for (const p of openProjectList) {
      const conf = allProjectConfigs[p.id] || getProjectConfig(p.id);
      if (!conf.icon || conf.icon === '📁' || conf.icon === '🚀') {
        void autoDetectProjectIcon(p.id, p.root_path);
      }
    }
  }, [openProjectList, allProjectConfigs]);

  const [cleaningAllWorkspaces, setCleaningAllWorkspaces] = useState(false);
  async function handleCleanAllWorkspaces() {
    setCleaningAllWorkspaces(true);
    let cleanedWorktrees = 0;
    let sweptBranches = 0;
    try {
      for (const p of openProjectList) {
        try {
          const c1 = await cleanupStaleWorktrees(p.id);
          const c2 = await sweepOrphanWorktrees(p.id);
          const b = await sweepAgentBranches(p.id);
          await pruneWorktrees(p.id);
          cleanedWorktrees += c1 + c2;
          sweptBranches += b.deleted.length;
        } catch {
          // ignore individual project failure
        }
      }
      showToast(
        `Workspace cleanup complete: pruned ${cleanedWorktrees} worktree(s) and swept ${sweptBranches} branch(es) across ${openProjectList.length} project(s)`,
        'info'
      );
    } finally {
      setCleaningAllWorkspaces(false);
    }
  }

  const settingsSearchResults = useMemo(() => {
    // A tab hidden from the nav must not be reachable through search either.
    const query = settingsQuery.trim().toLowerCase();
    if (!query) return [];
    return settingsSearchEntries
      .filter((entry) => {
        if (!settingsNavGroups.some((group) => group.tabs.includes(entry.tab))) return false;
        const haystack = `${entry.label} ${entry.section} ${entry.tab} ${entry.keywords ?? ''}`.toLowerCase();
        return haystack.includes(query);
      })
      .slice(0, 8);
  }, [settingsQuery]);

  function selectSettingsSearchResult(result: SettingsSearchEntry) {
    setActiveTab(result.tab);
    setSettingsQuery('');
    if (result.target === 'page') {
      if (panelRef.current) panelRef.current.scrollTop = 0;
      return;
    }
    window.setTimeout(() => {
      const modal = document.querySelector('.settings-modal');
      if (!modal) return;
      const attribute = result.target === 'section' ? 'data-settings-section' : 'data-settings-key';
      const key = settingsSearchKey(result.target === 'section' ? result.section : result.label);
      const target = Array.from(modal.querySelectorAll<HTMLElement>(`[${attribute}]`))
        .find((element) => element.getAttribute(attribute) === key);
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 0);
  }

  // Local models downloader state
  const [localModels, setLocalModels] = useState<any[]>([]);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, { progress: number; phase: string }>>({});
  const [localModelsLoading, setLocalModelsLoading] = useState(false);

  const loadLocalModels = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLocalModelsLoading(true);
    try {
      const models = await invoke<any[]>('list_downloadable_models');
      setLocalModels(models);
    } catch (err) {
      showToast(String(err), 'error');
    } finally {
      setLocalModelsLoading(false);
    }
  }, []);

  const handleDownloadModel = useCallback(async (modelId: string) => {
    if (!isTauriRuntime()) return;
    setDownloadProgress(prev => ({ ...prev, [modelId]: { progress: 0, phase: 'initiating' } }));
    try {
      await invoke('download_model', { modelId });
      showToast('Download started in background', 'info');
    } catch (err) {
      setDownloadProgress(prev => {
        const next = { ...prev };
        delete next[modelId];
        return next;
      });
      showToast(String(err), 'error');
    }
  }, []);

  const handleCancelDownload = useCallback(async (modelId: string) => {
    if (!isTauriRuntime()) return;
    try {
      await invoke('cancel_download', { modelId });
    } catch (err) {
      showToast(String(err), 'error');
    }
  }, []);

  const handleDeleteModel = useCallback(async (modelId: string) => {
    let confirmed = false;
    if (isTauriRuntime()) {
      try {
        const { ask } = await import('@tauri-apps/plugin-dialog');
        confirmed = await ask('Are you sure you want to delete this model?', {
          title: 'Delete Model',
          kind: 'warning',
        });
      } catch (err) {
        console.error('Failed to show Tauri ask dialog:', err);
        confirmed = window.confirm('Are you sure you want to delete this model?');
      }
    } else {
      confirmed = window.confirm('Are you sure you want to delete this model?');
    }

    if (!confirmed) return;
    try {
      await invoke('delete_model', { modelId });
      showToast('Model deleted successfully', 'success');
      void loadLocalModels();
    } catch (err) {
      showToast(String(err), 'error');
    }
  }, [loadLocalModels]);

  useEffect(() => {
    if (activeTab === 'models') {
      void loadLocalModels();
    }
  }, [activeTab, loadLocalModels]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    
    let unlistenProgress: (() => void) | undefined;
    let unlistenError: (() => void) | undefined;
    let unlistenCancelled: (() => void) | undefined;
    
    const setupListeners = async () => {
      unlistenProgress = await listen<any>('download-progress', (event) => {
        const { model_id, progress, phase } = event.payload;
        setDownloadProgress((prev) => ({
          ...prev,
          [model_id]: { progress, phase },
        }));
        
        if (phase === 'done') {
          void loadLocalModels();
          setDownloadProgress((prev) => {
            const next = { ...prev };
            delete next[model_id];
            return next;
          });
          showToast(`Model downloaded successfully`, 'success');
        }
      });

      unlistenError = await listen<any>('download-error', (event) => {
        const { model_id, error } = event.payload;
        setDownloadProgress((prev) => {
          const next = { ...prev };
          delete next[model_id];
          return next;
        });
        showToast(`Failed to download model: ${error}`, 'error');
      });

      unlistenCancelled = await listen<any>('download-cancelled', (event) => {
        const { model_id } = event.payload;
        setDownloadProgress((prev) => {
          const next = { ...prev };
          delete next[model_id];
          return next;
        });
        showToast('Download cancelled', 'info');
      });
    };
    
    void setupListeners();
    
    return () => {
      if (unlistenProgress) unlistenProgress();
      if (unlistenError) unlistenError();
      if (unlistenCancelled) unlistenCancelled();
    };
  }, [loadLocalModels]);

  const $customAgents = useStore(customAgents);
  useStore(acpExplicitCommands);
  const $acpCommandOverrides = useStore(acpCommandOverrides);
  // Every launchable agent not already listed above as a custom ACP agent. Any
  // of them can be declared ACP here — that is how a preset like Claude Code or
  // Antigravity reaches the native ACP transport — and each gets the Chat
  // enable switch whether it is native ACP or only declared so.
  const acpRegistryOn = useStore(acpRegistryEnabled);
  const discoveredAcp = useStore(discoveredAcpCommands);
  const [localAcpAgent, setLocalAcpAgent] = useState('');
  const localAcpCandidates = getAgentRoster().filter(({ command }) => {
    const key = command.trim().toLowerCase();
    return key !== 'agy' && (Boolean($acpCommandOverrides[key])
      || (!discoveredAcp[key] && !builtinAcpLauncher(command) && !structuredChatAgentFor(command)));
  });
  const localAcpEntry = localAcpCandidates.find(({ command }) => command === localAcpAgent) ?? localAcpCandidates[0];
  const localAcpKey = localAcpEntry?.command.trim().toLowerCase() ?? '';
  useStore(usageState);
  const disabledAcpCommands = useStore(acpDisabledCommands);

  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentCommand, setNewAgentCommand] = useState('');
  const [newAgentReadsRules, setNewAgentReadsRules] = useState(true);
  const [newAgentSupportsAcp, setNewAgentSupportsAcp] = useState(false);
  const [newAgentRegistryId, setNewAgentRegistryId] = useState('');
  const [acpAgents, setAcpAgents] = useState<AcpRegistryAgent[]>([]);
  const [acpLoading, setAcpLoading] = useState(false);
  const [acpError, setAcpError] = useState('');
  const [agentFormError, setAgentFormError] = useState('');
  // Result of asking the entered CLI whether it reads a rules file. `null` means
  // nothing has been checked yet (empty field, or a check in flight).
  const [rulesDetection, setRulesDetection] = useState<RulesFileDetection | null>(null);
  const [rulesDetecting, setRulesDetecting] = useState(false);
  // Set once the user clicks the checkbox themselves. Detection pre-fills the
  // box, but it must never yank a deliberate choice back — the user knows their
  // own CLI better than a byte scan does. A ref, not state: this is read when a
  // probe resolves, and making it a dependency would re-probe (relaunching a
  // process) every time the box is ticked.
  const rulesTouched = useRef(false);

  // Ask the entered CLI whether it reads a rules file, and pre-fill the
  // checkbox with the answer. Debounced because it launches a process: we want
  // one probe when typing settles, not one per keystroke. The generation guard
  // drops results from a command the user has already edited past.
  const rulesProbeGeneration = useRef(0);
  useEffect(() => {
    const command = newAgentCommand.trim();
    const generation = ++rulesProbeGeneration.current;
    if (!command) {
      setRulesDetection(null);
      setRulesDetecting(false);
      return;
    }
    setRulesDetecting(true);
    const timer = setTimeout(() => {
      void detectRulesFileSupport(command).then((detection) => {
        if (rulesProbeGeneration.current !== generation) return;
        setRulesDetection(detection);
        setRulesDetecting(false);
        if (!rulesTouched.current) setNewAgentReadsRules(detection.readsRulesFile);
      });
    }, 600);
    return () => clearTimeout(timer);
  }, [newAgentCommand]);

  const [customLabel, setCustomLabel] = useState('');
  const [customKeys, setCustomKeys] = useState('');
  const [customAction, setCustomAction] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  // This selects which connection card is being managed. It deliberately does
  // not change the orchestrator: each Chat conversation owns that choice in
  // its composer.
  const [provider, setProvider] = useState<AiProviderId>(() => get(aiProvider));
  const [keyExists, setKeyExists] = useState(false);
  const [groqKeyExists, setGroqKeyExists] = useState(false);
  const [openaiKeyExists, setOpenaiKeyExists] = useState(false);
  const [xaiKeyExists, setXaiKeyExists] = useState(false);
  const [vercelKeyExists, setVercelKeyExists] = useState(false);
  const [providerLiveModels, setProviderLiveModels] = useState<Record<string, AiModelOption[]>>({});
  const [modelLoading, setModelLoading] = useState(false);
  const [providerModelError, setProviderModelError] = useState('');
  const [localUrlInput, setLocalUrlInput] = useState('');
  const providerLiveModelsRef = useRef<Record<string, AiModelOption[]>>({});

  useEffect(() => {
    providerLiveModelsRef.current = providerLiveModels;
  }, [providerLiveModels]);

  const [completionLiveModels, setCompletionLiveModels] = useState<Record<string, AiModelOption[]>>({});
  const completionLiveModelsRef = useRef<Record<string, AiModelOption[]>>({});

  useEffect(() => {
    completionLiveModelsRef.current = completionLiveModels;
  }, [completionLiveModels]);

  const [providerSttModels, setProviderSttModels] = useState<Record<string, AiModelOption[]>>({});
  const [sttModelLoading, setSttModelLoading] = useState(false);
  const [providerRealtimeModels, setProviderRealtimeModels] = useState<Record<string, AiModelOption[]>>({});
  const [realtimeModelLoading, setRealtimeModelLoading] = useState(false);
  const providerRealtimeModelsRef = useRef<Record<string, AiModelOption[]>>({});

  useEffect(() => {
    providerRealtimeModelsRef.current = providerRealtimeModels;
  }, [providerRealtimeModels]);

  const [updateMessage, setUpdateMessage] = useState('');
  const [availableShells, setAvailableShells] = useState<ShellInfo[]>([]);

  const currentActiveTheme = useStore(activeTheme);
  const bgPresent = useStore(backgroundImagePresent);
  const bgAssetUrl = useStore(backgroundImageAssetUrl);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const settingsNavRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (!active || settingsQuery) return;
    const item = settingsNavRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    item?.scrollIntoView?.({ block: 'nearest' });
  }, [active, activeTab, currentSelectedProj?.id, settingsQuery]);

  const github = useGithubSignIn();
  const [githubCopied, setGithubCopied] = useState(false);

  const gitlabSc = useSourceControlSignIn('gitlab');
  const bitbucketSc = useSourceControlSignIn('bitbucket');
  const otherSc = useSourceControlSignIn('other');
  const [tokenDrafts, setTokenDrafts] = useState<Record<string, string>>({});

  async function copyGithubCode() {
    if (!github.device) return;
    try {
      await navigator.clipboard.writeText(github.device.user_code);
      setGithubCopied(true);
      window.setTimeout(() => setGithubCopied(false), 1500);
    } catch {
      // Clipboard unavailable — the code is still visible on screen.
    }
  }

  // The workspace stays mounted behind this page. Reuse the focus/shortcut
  // guard for the page's lifetime, with a separate ref for content scrolling.
  useModalFocus(pageRef, undefined, active);

  useEffect(() => {
    if (!active) return;
    function handleSettingsKeyDown(event: KeyboardEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!pageRef.current?.contains(target) && !target.closest('.sselect-panel, .dd-menu')) return;

      // Inert keeps the workspace out of focus, but its window key listeners
      // are still alive. Consume the page's keys before they reach those panes.
      event.stopPropagation();
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Let a portaled picker or nested modal close itself before leaving Settings.
      if (document.querySelector('.sselect-panel, .dd-menu, .rsw-overlay, .rfp-overlay')) return;
      event.preventDefault();
      const search = pageRef.current?.querySelector<HTMLInputElement>('.settings-search-input');
      if (search?.value) {
        setSettingsQuery('');
      } else {
        onclose();
      }
    }
    document.addEventListener('keydown', handleSettingsKeyDown);
    return () => document.removeEventListener('keydown', handleSettingsKeyDown);
  }, [active, onclose]);

  const currentFontSize = useStore(fontSize);
  const currentFontFamily = useStore(fontFamily);
  const currentTabSize = useStore(tabSize);
  const currentWordWrap = useStore(wordWrap);
  const currentMinimap = useStore(minimap);
  const currentVimMode = useStore(vimMode);
  const currentColumnSelection = useStore(columnSelection);
  const currentEnableLsp = useStore(enableLsp);
  const currentShowHidden = useStore(showHidden);
  const currentShowSnapshotsTab = useStore(showSnapshotsTab);
  const currentGlobalWorkspaceCleanupRule = useStore(globalWorkspaceCleanupRule);
  const currentNotifications = useStore(notificationsEnabled);
  const currentAwaySummary = useStore(awaySummaryEnabled);
  const currentAgentPreviewBrowser = useStore(agentPreviewBrowser);
  const currentShowAgentBrowserCursor = useStore(showAgentBrowserCursor);
  const currentAgentBrowserAutoShow = useStore(agentBrowserAutoShow);
  const currentComputerUse = useStore(computerUse);
  const currentComputerUseFullAccess = useStore(computerUseFullAccess);
  const currentAgentWorkspaceTrustOverrides = useStore(agentWorkspaceTrustOverrides);
  const currentAgentStatusHooksEnabled = useStore(agentStatusHooksEnabled);
  const currentAgentAutoGenerateTitles = useStore(agentAutoGenerateTitles);
  const currentTokenSaver = useStore(tokenSaver);
  const currentAgentCodexOwnServer = useStore(agentCodexOwnServer);
  const currentAgentWarnCodexSharedServer = useStore(agentWarnCodexSharedServer);
  const currentProjectId = useStore(activeProjectId);
  // Null until the backend answers; the row stays disabled until then.
  const [computerUseAvailable, setComputerUseAvailable] = useState<boolean | null>(null);
  const [computerUseExpanded, setComputerUseExpanded] = useState(false);
  useEffect(() => {
    let live = true;
    void computerUseSupported().then((ok) => {
      if (live) setComputerUseAvailable(ok);
    });
    return () => {
      live = false;
    };
  }, []);
  const currentAgentFailover = useStore(agentFailover);
  const currentFailoverHeadroom = useStore(agentFailoverHeadroomPercent);
  const currentFailoverCrossProvider = useStore(agentFailoverCrossProvider);
  const currentFailoverSuccessor = useStore(agentFailoverSuccessor);
  const currentFailoverCheckout = useStore(agentFailoverCheckout);
  const failoverAgents = getAgentRoster().filter(({ command }) => canDeclareTurnEnd(command));
  const failoverAgentOptions: DropdownOption[] = [
    { value: '', label: 'Automatic' },
    ...failoverAgents.map(({ command, name }) => ({
      value: command,
      label: name,
      icon: <AgentBrandMark command={command} name={name} />,
    })),
  ];
  if (currentFailoverSuccessor && !failoverAgents.some(({ command }) => command === currentFailoverSuccessor)) {
    failoverAgentOptions.push({
      value: currentFailoverSuccessor,
      label: `${currentFailoverSuccessor} (unavailable)`,
      icon: <AgentBrandMark command={currentFailoverSuccessor} name={null} />,
    });
  }
  const currentKeepAwakeMode = useStore(keepAwakeMode);
  const currentAutoSettleEnabled = useStore(autoSettleEnabled);
  const currentAutoSettleIdleMs = useStore(autoSettleIdleMs);
  const currentSourceControlProvider = useStore(sourceControlProvider);
  const keepAwake = useStore(keepAwakeState);
  const currentCloseBehavior = useStore(closeBehavior);
  const currentZoom = useStore(uiZoom);
  const currentUiFontSize = useStore(uiFontSize);
  const currentMatchTerminalFont = useStore(matchTerminalFont);
  const currentAccentColor = useStore(accentColor);
  const currentFormatOnSave = useStore(formatOnSave);
  const currentAutoSave = useStore(autoSave);
  const currentAppearance = useStore(appearance);
  const bgEnabled = useStore(backgroundImageEnabled);
  const bgBlur = useStore(backgroundImageBlur);
  const glassOpacity = Math.max(MIN_PANEL_OPACITY, useStore(backgroundGlassOpacity));
  const vibrancy = useStore(uiVibrancy);
  const contrast = useStore(uiContrast);
  const shortcuts = useStore(userShortcuts);
  const shell = useStore(terminalShell);
  const termFontSize = useStore(terminalFontSize);
  const scrollback = useStore(terminalScrollback);
  const cursorStyle = useStore(terminalCursorStyle);
  const renderer = useStore(terminalRenderer);
  const update = useStore(pendingUpdate);
  const checking = useStore(updateChecking);
  const checkingAgents = useStore(agentUpdates).checking;
  const downloading = useStore(updateDownloading);
  const progress = useStore(updateProgress);
  const completionEnabled = useStore(aiGhostTextEnabled);
  const completionProvider = useStore(aiCompletionProvider);
  const completionModelMap = useStore(aiCompletionModelByProvider);
  const voiceInput = useStore(voiceInputProvider);
  const voiceInputModel = useStore(currentVoiceInputModel);
  const voiceRefinement = useStore(voiceRefinementEnabled);
  const vocabulary = useStore(dictationVocabulary);
  const smartVad = useStore(smartVadEnabled);
  const transcriptionSend = useStore(transcriptionAutoSend);
  const refinementProvider = useStore(voiceAiProvider);
  const refinementModel = useStore(currentVoiceAiModel);
  const announceCompletions = useStore(announceAgentCompletions);
  const baseUrls = useStore(aiBaseUrlByProvider);
  const defaultAccentColor = currentActiveTheme?.colors?.accent ?? (currentAppearance === 'dark' ? '#ffffff' : '#000000');
  const displayedAccentColor = currentAccentColor || defaultAccentColor;

  const providerDef = getProviderDef(provider);
  const localProvider = isLocalProvider(provider);
  // A ChatGPT sign-in stands in for this provider's key, so the rest of
  // Settings (and the model list) can treat it exactly like a saved key.
  const handleChatGptSignedIn = useCallback((signedIn: boolean) => {
    setKeyExists(signedIn);
    if (signedIn) void loadLiveModels('chatgpt', true);
  }, []);
  const completionDef = getProviderDef(completionProvider);
  const completionModels = completionLiveModels[completionProvider] ?? completionDef.models;
  const completionModel = completionModelMap[completionProvider] || completionDef.defaultModel;
  const voiceInputModels = useMemo(() => {
    const curated = getVoiceInputModelOptions(voiceInput);
    const live = providerSttModels[voiceInput as AiProviderId];
    // The batch transcription catalog may omit the realtime-only model.
    const realtime = curated.find(m => (voiceInput === 'openai' && m.id === 'gpt-live-transcribe')
      || (voiceInput === 'google' && m.id === 'gemini-4-live'));
    const base = !live?.length ? curated : realtime
      ? [realtime, ...live.filter(m => m.id !== realtime.id)]
      : live;
    if (voiceInputModel && !base.some((m) => m.id === voiceInputModel)) {
      const fallback = curated.find((m) => m.id === voiceInputModel);
      return [fallback ?? { id: voiceInputModel, label: voiceInputModel, description: '' }, ...base];
    }
    return base;
  }, [voiceInput, voiceInputModel, providerSttModels]);

  const selectedVoiceInputModel = useMemo(
    () => voiceInputModels.find((m) => m.id === voiceInputModel),
    [voiceInputModels, voiceInputModel],
  );

  const refinementModels = useMemo(() => {
    const provider = getProviderDef(refinementProvider);
    const models = providerLiveModels[refinementProvider] ?? provider.models;
    if (!refinementModel || models.some(({ id }) => id === refinementModel)) return models;
    const selected = provider.models.find(({ id }) => id === refinementModel);
    return [selected ?? { id: refinementModel, label: refinementModel, description: '' }, ...models];
  }, [refinementModel, refinementProvider, providerLiveModels]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    panel.scrollTop = 0;
  }, [activeTab]);

  // Load available shells once on mount
  useEffect(() => {
    getAvailableShells().then(setAvailableShells).catch(() => setAvailableShells([]));
  }, []);

  const loadLiveModels = useCallback(async (prov: AiProviderId, force = false) => {
    if (!isTauriRuntime()) return;
    
    const isLocal = isLocalProvider(prov);
    const hasKey = isLocal ? true : await providerApiKeyExists(prov).catch(() => false);
    
    if (!hasKey) {
      setProviderLiveModels((prev) => {
        if (!prev[prov]) return prev;
        const next = { ...prev };
        delete next[prov];
        return next;
      });
      return;
    }

    if (!force && providerLiveModelsRef.current[prov]) {
      return;
    }
    
    setModelLoading(true);
    try {
      const remote = await listProviderModels(prov);
      if (remote.length === 0) {
        throw new Error(`${getProviderDef(prov).label} returned no usable models.`);
      }
      const curated = new Map(getProviderDef(prov).models.map((m) => [m.id, m]));
      const merged: AiModelOption[] = remote.map((r) => {
        const c = curated.get(r.id);
        return {
          id: r.id,
          label: c?.label ?? r.label ?? r.id,
          description: c?.description ?? '',
          free: c?.free ?? r.id.endsWith(':free'),
          supported: r.supported,
          supportReason: r.supportReason,
        };
      });
      setProviderLiveModels((prev) => ({
        ...prev,
        [prov]: merged,
      }));
      if (prov === provider) setProviderModelError('');
    } catch (err) {
      console.error('Failed to load models for provider:', prov, err);
      if (prov === provider) {
        setProviderModelError(
          err instanceof Error ? err.message : 'Could not load the model list.',
        );
      }
    } finally {
      setModelLoading(false);
    }
  }, [provider]);

  const loadCompletionLiveModels = useCallback(async (prov: AiProviderId, force = false) => {
    if (!isTauriRuntime()) return;
    
    const isLocal = isLocalProvider(prov);
    const hasKey = isLocal ? true : await providerApiKeyExists(prov).catch(() => false);
    
    if (!hasKey) {
      setCompletionLiveModels((prev) => {
        if (!prev[prov]) return prev;
        const next = { ...prev };
        delete next[prov];
        return next;
      });
      return;
    }

    if (!force && completionLiveModelsRef.current[prov]) {
      return;
    }
    
    try {
      const remote = await listProviderModels(prov);
      if (remote.length === 0) {
        throw new Error(`${getProviderDef(prov).label} returned no usable models.`);
      }
      const curated = new Map(getProviderDef(prov).models.map((m) => [m.id, m]));
      const merged: AiModelOption[] = remote.map((r) => {
        const c = curated.get(r.id);
        return {
          id: r.id,
          label: c?.label ?? r.label ?? r.id,
          description: c?.description ?? '',
          free: c?.free ?? r.id.endsWith(':free'),
          supported: r.supported,
          supportReason: r.supportReason,
        };
      });
      setCompletionLiveModels((prev) => ({
        ...prev,
        [prov]: merged,
      }));
    } catch (err) {
      console.error('Failed to load completion models for provider:', prov, err);
    }
  }, []);

  const loadSttModels = useCallback(async (prov: VoiceInputProviderId, force = false) => {
    if (!isTauriRuntime() || prov === 'webspeech') return;
    const pid = prov as AiProviderId;
    const isLocal = isLocalProvider(pid);
    // Fresh: the key may have been saved under Read aloud, past this cache.
    const hasKey = isLocal ? true : await providerApiKeyExists(pid, { fresh: true }).catch(() => false);
    if (!hasKey) return;
    if (!force && providerSttModels[pid]) return;

    setSttModelLoading(true);
    try {
      const remote = await listProviderModels(pid, 'stt');
      const curated = new Map(getVoiceInputModelOptions(prov).map((m) => [m.id, m]));
      const merged: AiModelOption[] = remote.map((r) => {
        const c = curated.get(r.id);
        return {
          id: r.id,
          label: c?.label ?? r.label ?? r.id,
          description: c?.description ?? '',
        };
      });
      if (merged.length) setProviderSttModels((prev) => ({ ...prev, [pid]: merged }));
    } catch (err) {
      console.error(`Failed to load speech-to-text models for ${pid}:`, err);
    } finally {
      setSttModelLoading(false);
    }
  }, [providerSttModels]);

  const loadRealtimeModels = useCallback(async (prov: AiProviderId, force = false) => {
    if (!isTauriRuntime()) return;

    const hasKey = await providerApiKeyExists(prov).catch(() => false);
    if (!hasKey) return;

    if (!force && providerRealtimeModelsRef.current[prov]) {
      return;
    }

    setRealtimeModelLoading(true);
    try {
      const remote = await listProviderModels(prov, 'realtime');
      const merged: AiModelOption[] = remote.map((r) => ({
        id: r.id,
        label: r.label ?? r.id,
        description: '',
      }));
      if (merged.length) {
        setProviderRealtimeModels((prev) => ({ ...prev, [prov]: merged }));
      }
    } catch (err) {
      console.error(`Failed to load realtime models for ${prov}:`, err);
    } finally {
      setRealtimeModelLoading(false);
    }
  }, []);

  useEffect(() => {
    setApiKeyInput('');
    setProviderModelError('');
    if (!isTauriRuntime()) {
      setKeyExists(false);
      return;
    }
    let active = true;
    providerApiKeyExists(provider)
      .then((exists) => {
        if (!active) return;
        setKeyExists(exists);
        const isLocal = isLocalProvider(provider);
        if (exists || isLocal) {
          void loadLiveModels(provider);
        }
      })
      .catch(() => {
        if (!active) return;
        setKeyExists(false);
      });
    return () => {
      active = false;
    };
  }, [provider, loadLiveModels]);

  useEffect(() => {
    const isLocal = isLocalProvider(completionProvider);
    let active = true;
    providerApiKeyExists(completionProvider)
      .then((exists) => {
        if (!active) return;
        if (exists || isLocal) {
          void loadCompletionLiveModels(completionProvider);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [completionProvider, loadCompletionLiveModels]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    providerApiKeyExists('groq')
      .then((exists) => { if (active) setGroqKeyExists(exists); })
      .catch(() => { if (active) setGroqKeyExists(false); });
    providerApiKeyExists('openai')
      .then((exists) => { if (active) setOpenaiKeyExists(exists); })
      .catch(() => { if (active) setOpenaiKeyExists(false); });
    providerApiKeyExists('xai')
      .then((exists) => { if (active) setXaiKeyExists(exists); })
      .catch(() => { if (active) setXaiKeyExists(false); });
    providerApiKeyExists('vercel')
      .then((exists) => { if (active) setVercelKeyExists(exists); })
      .catch(() => { if (active) setVercelKeyExists(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (activeTab !== 'voice') return;
    const loadChatModels = async (prov: string) => {
      const pid = prov as AiProviderId;
      const isLocal = isLocalProvider(pid);
      const hasKey = isLocal ? true : await providerApiKeyExists(pid).catch(() => false);
      if (hasKey) {
        void loadLiveModels(pid);
      }
    };
    if (refinementProvider) void loadChatModels(refinementProvider);
    if (voiceInput && voiceInput !== 'webspeech') {
      void loadSttModels(voiceInput);
    }
    void loadRealtimeModels('openai');
    void loadRealtimeModels('xai');
    void loadRealtimeModels('vercel');
  }, [activeTab, refinementProvider, voiceInput, loadLiveModels, loadRealtimeModels, loadSttModels]);

  useEffect(() => {
    setLocalUrlInput(getProviderBaseUrl(provider, baseUrls) || '');
  }, [provider, baseUrls]);

  const handleSaveLocalUrl = useCallback((val: string) => {
    const trimmed = val.trim();
    setProviderBaseUrl(provider, trimmed);
    showToast(`${providerDef.label} server URL saved`, 'success');
    void loadLiveModels(provider, true);
    void loadCompletionLiveModels(provider, true);
  }, [provider, providerDef.label, loadLiveModels, loadCompletionLiveModels]);

  const handleResetLocalUrl = useCallback(() => {
    const defaultUrl = providerDef.defaultBaseUrl ?? '';
    setLocalUrlInput(defaultUrl);
    setProviderBaseUrl(provider, defaultUrl);
    showToast(`${providerDef.label} server URL reset to default`, 'info');
    void loadLiveModels(provider, true);
    void loadCompletionLiveModels(provider, true);
  }, [provider, providerDef, loadLiveModels, loadCompletionLiveModels]);

  async function saveKey() {
    if (!apiKeyInput.trim()) return;
    if (!isTauriRuntime()) {
      showToast('Keychain is available in the desktop app.', 'info');
      return;
    }
    await saveProviderApiKey(provider, apiKeyInput);
    setApiKeyInput('');
    setKeyExists(true);
    showToast(`${providerDef.label} key saved`, 'success');
    void loadLiveModels(provider, true);
    void loadCompletionLiveModels(provider, true);
  }

  async function clearKey() {
    if (!isTauriRuntime()) {
      showToast('Keychain is available in the desktop app.', 'info');
      return;
    }
    await clearProviderApiKey(provider);
    setKeyExists(false);
    setProviderLiveModels((prev) => {
      const next = { ...prev };
      delete next[provider];
      return next;
    });
    setCompletionLiveModels((prev) => {
      const next = { ...prev };
      delete next[provider];
      return next;
    });
    showToast(`${providerDef.label} key removed`, 'success');
  }

  async function checkUpdates() {
    setUpdateMessage('');
    if (!isTauriRuntime()) {
      setUpdateMessage('Update checks are available in the desktop app.');
      return;
    }
    try {
      const [app] = await Promise.allSettled([checkForUpdate(), checkAgentUpdates(true)]);
      const latest = get(pendingUpdate);
      const status = get(agentUpdates);
      const entries = Object.values(status.byCommand);
      const available = entries.filter(item => item.updateAvailable).length;
      const incomplete = entries.some(item => !item.latest)
        || get(usageState).detected.some(item => item.installed && !status.byCommand[item.command]);
      const messages = [app.status === 'rejected' ? 'Could not check Spacron.'
        : latest ? `Spacron v${latest.version} is available.` : 'Spacron is up to date.'];
      if (status.checkFailed) messages.push('Could not check agents and runtimes.');
      else {
        if (available) messages.push(`${available} agent or runtime update${available === 1 ? '' : 's'} available.`);
        if (incomplete) messages.push('Some agents or runtimes need a manual check.');
        else if (!available && entries.length) messages.push('No pending agent or runtime updates.');
      }
      setUpdateMessage(messages.join(' '));
    } catch {
      setUpdateMessage('Could not check for updates.');
    }
  }

  function updateShortcut(id: string, keys: string) {
    const trimmed = keys.trim();
    if (!trimmed) return;
    const targetCanonical = canonicalShortcutString(trimmed) || trimmed.toLowerCase();
    const conflict = shortcuts.find(
      (s) => s && s.id !== id && (canonicalShortcutString(s.keys) || s.keys.trim().toLowerCase()) === targetCanonical,
    );
    if (conflict) {
      showToast(`'${formatShortcutLabel(trimmed)}' is already assigned to ${conflict.label}.`, 'warning');
      return;
    }
    const snap = get(chatSnapshotSettings);
    if (snap?.enabled && canonicalShortcutString(snap.shortcut) === targetCanonical) {
      showToast(`'${formatShortcutLabel(trimmed)}' is already used by the global SnapShots shortcut in Settings → Chat.`, 'warning');
      return;
    }
    userShortcuts.set(
      shortcuts.map((shortcut) => (shortcut.id === id ? { ...shortcut, keys: trimmed } : shortcut)),
    );
  }

  function handleAddShortcut() {
    if (!customLabel.trim() || !customKeys.trim() || !customAction) {
      showToast('Please fill out all fields to add a shortcut.', 'warning');
      return;
    }

    const trimmed = customKeys.trim();
    const targetCanonical = canonicalShortcutString(trimmed) || trimmed.toLowerCase();
    const conflict = shortcuts.find(
      (s) => s && (canonicalShortcutString(s.keys) || s.keys.trim().toLowerCase()) === targetCanonical,
    );
    if (conflict) {
      showToast(`'${formatShortcutLabel(trimmed)}' is already assigned to ${conflict.label}.`, 'warning');
      return;
    }
    const snap = get(chatSnapshotSettings);
    if (snap?.enabled && canonicalShortcutString(snap.shortcut) === targetCanonical) {
      showToast(`'${formatShortcutLabel(trimmed)}' is already used by the global SnapShots shortcut in Settings → Chat.`, 'warning');
      return;
    }

    const newId = `custom_${Math.random().toString(36).substring(2, 9)}`;
    const newShortcut: KeyboardShortcut = {
      id: newId,
      label: customLabel.trim(),
      keys: trimmed,
      action: customAction,
    };

    userShortcuts.set([...shortcuts, newShortcut]);
    setCustomLabel('');
    setCustomKeys('');
    setCustomAction('');
    showToast('Custom shortcut added successfully.', 'info');
  }

  function handleDeleteShortcut(id: string) {
    userShortcuts.set(shortcuts.filter((s) => s && s.id !== id));
    showToast('Shortcut deleted.', 'info');
  }

  function handleAddCustomAgent() {
    const name = newAgentName.trim();
    const command = newAgentCommand.trim();
    if (!name || !command) {
      setAgentFormError('Give the agent a name and a launch command.');
      return;
    }
    const created = addCustomAgent({
      name,
      command,
      readsRulesFile: newAgentReadsRules,
      supportsAcp: newAgentSupportsAcp,
      registryId: newAgentRegistryId,
    });
    if (!created) {
      setAgentFormError('An agent with that launch command already exists.');
      return;
    }
    setNewAgentName('');
    setNewAgentCommand('');
    setNewAgentReadsRules(true);
    setNewAgentSupportsAcp(false);
    setNewAgentRegistryId('');
    setRulesDetection(null);
    rulesTouched.current = false;
    setAgentFormError('');
    showToast(`Added "${created.name}". It's now in the spawn picker.`, 'success');
  }

  async function loadAcpAgents() {
    setAcpLoading(true);
    setAcpError('');
    try {
      setAcpAgents(await fetchAcpRegistry());
    } catch (error) {
      setAcpError(error instanceof Error ? error.message : String(error));
    } finally {
      setAcpLoading(false);
    }
  }

  function handleRemoveCustomAgent(id: string, name: string) {
    deleteCustomAgent(id);
    showToast(`Removed "${name}".`, 'info');
  }

  async function resetAllSettings() {
    const electron = getElectronBridge();
    if (electron) {
      try {
        await electron.app.factoryReset();
      } catch (error) {
        showToast(`Factory reset could not finish: ${error instanceof Error ? error.message : error}`, 'error');
      }
      return;
    }

    let confirmed = false;
    const message =
      'This clears local workspace history and settings. Your agent accounts and project folders are kept.';
    if (isTauriRuntime()) {
      try {
        const { ask } = await import('@tauri-apps/plugin-dialog');
        confirmed = await ask(message, {
          title: 'Factory Reset',
          kind: 'warning',
        });
      } catch (err) {
        console.error('Failed to show Tauri ask dialog:', err);
        confirmed = window.confirm(message);
      }
    } else {
      confirmed = window.confirm(message);
    }

    if (!confirmed) return;

    // Clear everything: workspaces, localStorage keys, and settings.
    await resetAllApplicationState();
    removedPresetAgents.set([]);

    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('forge_active_theme');
    }
    try {
      const { loadThemes } = await import('$lib/stores/theme');
      await loadThemes();
    } catch (e) {
      console.error('Failed to reload themes after reset:', e);
    }

    window.location.reload();
  }

  return (
    <div className="settings-page-host" style={active ? undefined : { display: 'none' }} onClick={(event) => { if (event.target === event.currentTarget) onclose(); }}>
      <div className="settings-modal settings-page" ref={pageRef} role="region" aria-label="Settings">
        <div className="settings-body">
          <aside className="settings-sidebar" aria-label="Settings navigation">
            <div className="settings-search-wrap">
              <svg className="settings-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="1.8" />
                <path d="m16 16 4.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
              <input
                className="settings-search-input"
                value={settingsQuery}
                onChange={(event) => setSettingsQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && settingsSearchResults[0]) {
                    event.preventDefault();
                    selectSettingsSearchResult(settingsSearchResults[0]);
                  }
                }}
                placeholder="Search settings"
                aria-label="Search settings"
                autoComplete="off"
              />
              {settingsQuery && (
                <button
                  type="button"
                  className="settings-search-clear"
                  onClick={() => setSettingsQuery('')}
                  aria-label="Clear settings search"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                </button>
              )}
              {settingsQuery && (
                <div className="settings-search-results" role="listbox" aria-label="Matching settings">
                  {settingsSearchResults.length > 0 ? settingsSearchResults.map((result) => (
                    <button
                      type="button"
                      className="settings-search-result"
                      key={result.id}
                      onClick={() => selectSettingsSearchResult(result)}
                    >
                      <span>{result.label}</span>
                      <small>{result.target === 'page' ? result.section : (
                        <>{tabs.find((tab) => tab.id === result.tab)?.label ?? result.tab} · {result.section}</>
                      )}</small>
                    </button>
                  )) : (
                    <p className="settings-search-empty">No matching settings</p>
                  )}
                </div>
              )}
            </div>
            <nav ref={settingsNavRef} className="settings-tabs" aria-label="Settings sections">
              {settingsNavGroups.map((group) => {
                if (group.label === 'Projects') {
                  return (
                    <section className="settings-nav-group" key="projects">
                      <h3>Projects</h3>
                      {openProjectList.length > 0 ? (
                        openProjectList.map((p) => {
                          const pConfig = projectConfigFor(allProjectConfigs, p.root_path, p.id);
                          const isSelected = activeTab === 'project' && currentSelectedProj && (
                            currentSelectedProj.id === p.id ||
                            normalizeProjectPath(currentSelectedProj.root_path) === normalizeProjectPath(p.root_path)
                          );
                          const isActive = activeProjId && (
                            p.id === activeProjId ||
                            normalizeProjectPath(p.root_path) === normalizeProjectPath(activeProjId)
                          );
                          return (
                            <button
                              key={p.id}
                              className={isSelected ? 'active' : undefined}
                              aria-current={isSelected ? 'page' : undefined}
                              onClick={() => {
                                setSelectedProjectId(p.root_path);
                                setActiveTab('project');
                              }}
                              title={p.root_path}
                            >
                              <span className="settings-tab-project-icon" aria-hidden="true">
                                <ProjectIconBadge icon={projectIconFor(allProjectConfigs, p.root_path, p.id)} size={15} />
                              </span>
                              <span className="settings-tab-project-name">{pConfig.displayName || p.name}</span>
                              {isActive && <span className="project-chip-active-dot" title="Active workspace project" />}
                            </button>
                          );
                        })
                      ) : (
                        <button
                          className={activeTab === 'project' ? 'active' : undefined}
                          aria-current={activeTab === 'project' ? 'page' : undefined}
                          onClick={() => setActiveTab('project')}
                        >
                          <svg
                            className="settings-tab-icon"
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.7"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d={settingsTabIconPaths.project} />
                          </svg>
                          <span>Project Settings</span>
                        </button>
                      )}
                    </section>
                  );
                }

                return (
                  <section className="settings-nav-group" key={group.label}>
                    <h3>{group.label}</h3>
                    {group.tabs.map((tabId) => {
                      const tab = tabs.find((item) => item.id === tabId)!;
                      return (
                        <button
                          key={tab.id}
                          className={activeTab === tab.id ? 'active' : undefined}
                          aria-current={activeTab === tab.id ? 'page' : undefined}
                          onClick={() => setActiveTab(tab.id)}
                        >
                          <svg
                            className="settings-tab-icon"
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.7"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d={settingsTabIconPaths[tab.id]} />
                          </svg>
                          <span>{tab.label}</span>
                          {tab.id === 'computer-agent' && <em className="settings-tab-beta">Beta</em>}
                        </button>
                      );
                    })}
                  </section>
                );
              })}
            </nav>
          </aside>

          <main className={`settings-panel${userOnlyTabs.has(activeTab) ? ' user-only' : ''}`} data-tab={activeTab} ref={panelRef}>
            <div className="settings-topbar">
              <div className="settings-heading">
                <h2><span className="settings-title-prefix">Settings / </span>{(activeTab === 'project' && currentSelectedProj?.name) || tabs.find((tab) => tab.id === activeTab)?.label}</h2>
              </div>
              <button className="settings-topbar-close agent-ok" type="button" onClick={onclose} aria-label="Close settings" title="Close settings (Esc)">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
              </button>
            </div>
            {activeTab === 'project' && (
              <ProjectSettingsSection
                selectedProjectId={currentSelectedProj?.id || null}
                onSelectProject={setSelectedProjectId}
                onCloseSettings={onclose}
              />
            )}
            {activeTab === 'general' && (
              <>
                <Section title="Editor">
                  <SettingRow title="Font size" detail={`${currentFontSize}px`}>
                    <div className="num-control">
                      <button className="num-btn" onClick={() => fontSize.set(Math.max(10, currentFontSize - 1))}>−</button>
                      <span className="num-val">{currentFontSize}</span>
                      <button className="num-btn" onClick={() => fontSize.set(Math.min(32, currentFontSize + 1))}>+</button>
                    </div>
                  </SettingRow>
                  <SettingRow title="Font family" detail="Editor and terminal">
                    <input value={currentFontFamily} onChange={(event) => fontFamily.set(event.target.value)} placeholder="'JetBrains Mono', monospace" spellCheck={false} />
                  </SettingRow>
                  <SettingRow title="Tab size" detail={`${currentTabSize} spaces`}>
                    <div className="num-control">
                      <button className="num-btn" onClick={() => tabSize.set(Math.max(1, currentTabSize - 1))}>−</button>
                      <span className="num-val">{currentTabSize}</span>
                      <button className="num-btn" onClick={() => tabSize.set(Math.min(8, currentTabSize + 1))}>+</button>
                    </div>
                  </SettingRow>
                  <SettingRow title="Word wrap">
                    <Toggle label="Toggle word wrap" checked={currentWordWrap} onChange={wordWrap.set} />
                  </SettingRow>
                  <SettingRow title="Format on save">
                    <Toggle label="Toggle format on save" checked={currentFormatOnSave} onChange={formatOnSave.set} />
                  </SettingRow>
                  <SettingRow title="Auto save" detail="Saves the active file ~1s after you stop typing">
                    <Toggle label="Toggle auto save" checked={currentAutoSave} onChange={autoSave.set} />
                  </SettingRow>
                  <SettingRow title="Language server">
                    <Toggle label="Toggle language server" checked={currentEnableLsp} onChange={enableLsp.set} />
                  </SettingRow>
                  <SettingRow title="Minimap">
                    <Toggle label="Toggle minimap" checked={currentMinimap} onChange={minimap.set} />
                  </SettingRow>
                  <SettingRow title="Vim mode">
                    <Toggle label="Toggle Vim mode" checked={currentVimMode} onChange={vimMode.set} />
                  </SettingRow>
                  <SettingRow
                    title="Column selection"
                    detail={`Box-select with ${COLUMN_SELECT_GESTURE}, and stack cursors with ${ADD_CURSOR_GESTURE}`}
                  >
                    <Toggle label="Toggle column selection" checked={currentColumnSelection} onChange={columnSelection.set} />
                  </SettingRow>
                </Section>

                <Section title="Workspace">
                  <SettingRow title="Show hidden files" detail="Include dot-prefixed files in the explorer">
                    <Toggle label="Toggle hidden files" checked={currentShowHidden} onChange={showHidden.set} />
                  </SettingRow>
                  <SettingRow title="Show Workspace Snapshots" detail="Show snapshots tab in the sidebar activity bar">
                    <Toggle label="Toggle workspace snapshots" checked={currentShowSnapshotsTab} onChange={showSnapshotsTab.set} />
                  </SettingRow>
                  <SettingRow title="Workspace cleanup">
                    <StyledSelect<WorkspaceCleanupRule>
                      value={currentGlobalWorkspaceCleanupRule}
                      options={[
                        { id: 'merged_unchanged', label: 'Delete merged, Delete unchanged' },
                        { id: 'merged_only', label: 'Delete merged' },
                        { id: 'never', label: 'Never delete' },
                      ]}
                      onChange={globalWorkspaceCleanupRule.set}
                      ariaLabel="Workspace cleanup rule"
                    />
                  </SettingRow>
                  <SettingRow title="Clean workspaces now" detail="Removes stale worktrees and empty agent branches in open projects">
                    <button
                      type="button"
                      className="settings-action-btn"
                      onClick={() => void handleCleanAllWorkspaces()}
                      disabled={cleaningAllWorkspaces || openProjectList.length === 0}
                    >
                      {cleaningAllWorkspaces ? 'Cleaning…' : 'Clean all workspaces'}
                    </button>
                  </SettingRow>
                  <SettingRow title="Notifications">
                    <Toggle
                      label="Toggle notifications"
                      checked={currentNotifications}
                      onChange={(checked) => {
                        notificationsEnabled.set(checked);
                        if (checked) void requestNotificationPermission();
                      }}
                    />
                  </SettingRow>
                  <SettingRow title="While you were away" detail="A summary of agent work after 5 minutes away">
                    <Toggle
                      label="Toggle the while you were away card"
                      checked={currentAwaySummary}
                      onChange={(checked) => awaySummaryEnabled.set(checked)}
                    />
                  </SettingRow>
                </Section>

                <Section title="Window">
                  <div className="option-cards window-close-options" role="radiogroup" aria-label="When closing the window">
                    {([
                      { id: 'background' as const, label: 'Keep running', desc: 'Hide the window. Agents, terminals and the computer agent keep working.' },
                      { id: 'minimize' as const, label: 'Minimize', desc: 'Same, but the window stays on the taskbar.' },
                      { id: 'quit' as const, label: 'Quit Spacron', desc: 'Close the app and stop live terminals.' },
                    ]).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={currentCloseBehavior === opt.id}
                        className={`option-card window-close-option${currentCloseBehavior === opt.id ? ' selected' : ''}`}
                        onClick={() => closeBehavior.set(opt.id)}
                      >
                        <span className="option-title">
                          {opt.label}
                          <span className={`window-close-indicator${currentCloseBehavior === opt.id ? ' checked' : ''}`} aria-hidden="true">
                            {currentCloseBehavior === opt.id && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 4 4 10-10" /></svg>}
                          </span>
                        </span>
                        <span className="option-desc">{opt.desc}</span>
                      </button>
                    ))}
                  </div>
                  <p className="window-close-status" aria-live="polite">
                    {currentCloseBehavior === 'background'
                      ? 'Runs in the background when closed. Open or quit it from the Spacron icon near the clock.'
                      : currentCloseBehavior === 'minimize'
                        ? 'Minimizes when closed.'
                        : 'Quits completely when closed.'}
                  </p>
                </Section>
              </>
            )}

            {activeTab === 'source-control' && (
              <>
                <Section title="Task providers">
                  <LinearSettings onOpenKeyHelp={() => openExternalUrl('https://linear.app/docs/api-and-webhooks#api-keys')} />
                </Section>

                <Section title="Default provider">
                  <SettingRow
                    title="Source control provider"
                    detail="For cloning and publishing."
                  >
                    <Dropdown
                      options={[
                        { value: 'github', label: 'GitHub' },
                        { value: 'gitlab', label: 'GitLab' },
                        { value: 'bitbucket', label: 'Bitbucket' },
                        { value: 'other', label: 'Other (PAT only)' },
                      ]}
                      value={currentSourceControlProvider}
                      onChange={(val) => sourceControlProvider.set(val as 'github' | 'gitlab' | 'bitbucket' | 'other')}
                    />
                  </SettingRow>
                </Section>

                <Section title="Accounts">
                  <div className="settings-sc-row">
                    <div className="settings-sc-copy">
                      <span className="settings-sc-brand-icon github">
                        <GithubBrandIcon />
                      </span>
                      <div className="settings-sc-meta">
                        <div className="settings-sc-title-row">
                          <span className="settings-sc-provider-name">GitHub</span>
                          {currentSourceControlProvider === 'github' && (
                            <span className="settings-sc-default-pill">Default</span>
                          )}
                          {github.identity ? (
                            <span className="settings-sc-badge connected">
                              <span className="settings-sc-dot" />
                              Connected
                            </span>
                          ) : (
                            <span className="settings-sc-badge disconnected">Not connected</span>
                          )}
                        </div>
                        <span className="settings-sc-detail">
                          {github.identity
                            ? `@${github.identity.login} · ${github.identity.source === 'oauth' ? 'GitHub OAuth' : github.identity.source === 'gh-cli' ? 'GitHub CLI' : 'Personal access token'}`
                            : 'Private repositories and pull requests.'}
                        </span>
                        {github.identity && github.identity.scopes.length > 0 && (
                          <div className="settings-github-scopes" style={{ marginTop: '2px' }}>
                            {github.identity.scopes.map((s) => (
                              <span key={s} className="settings-github-scope">
                                {s}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="settings-sc-control">
                      {github.identity ? (
                        <button
                          type="button"
                          className="settings-sc-disconnect-btn"
                          onClick={() => void github.signOut()}
                        >
                          Sign out
                        </button>
                      ) : github.signingIn ? (
                        github.device ? (
                          <div className="settings-sc-device-flow">
                            <div className="settings-github-device-row">
                              <code className="settings-github-device-code">
                                {github.device.user_code}
                              </code>
                              <button
                                type="button"
                                className="settings-secondary"
                                onClick={() => void copyGithubCode()}
                              >
                                {githubCopied ? 'Copied' : 'Copy'}
                              </button>
                            </div>
                            <div className="settings-github-device-waiting">
                              <span className="settings-github-spinner" aria-hidden="true" />
                              <button
                                type="button"
                                className="settings-link-button"
                                onClick={() => void github.openInBrowser(github.device!.verification_uri)}
                              >
                                Authorize on GitHub
                              </button>
                              <button type="button" className="settings-secondary" onClick={github.cancel}>
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="settings-github-signin">
                            <div className="settings-github-device-waiting">
                              <span className="settings-github-spinner" aria-hidden="true" />
                              <span>Signing in with GitHub CLI…</span>
                            </div>
                            <button type="button" className="settings-secondary" onClick={github.cancel}>
                              Cancel
                            </button>
                          </div>
                        )
                      ) : (
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                          {github.options?.oauth_available && (
                            <button
                              type="button"
                              className="settings-primary"
                              onClick={() => void github.start()}
                            >
                              Sign in with GitHub
                            </button>
                          )}
                          {github.options?.gh_cli_available && (
                            <button
                              type="button"
                              className="settings-secondary"
                              onClick={() => void github.importGhCli()}
                            >
                              Use GitHub CLI
                            </button>
                          )}
                          {!github.options?.oauth_available && !github.options?.gh_cli_available && (
                            <small className="settings-github-note">
                              Paste PAT in Clone dialog.
                            </small>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {SOURCE_CONTROL_PROVIDERS.filter((p) => p.value !== 'github').map((provider) => {
                    const sc =
                      provider.value === 'gitlab'
                        ? gitlabSc
                        : provider.value === 'bitbucket'
                          ? bitbucketSc
                          : otherSc;
                    const draft = tokenDrafts[provider.value] ?? '';
                    const isDefault = currentSourceControlProvider === provider.value;
                    const placeholder =
                      provider.value === 'gitlab'
                        ? 'glpat-...'
                        : provider.value === 'bitbucket'
                          ? 'App password'
                          : 'Personal access token';
                    const providerDesc =
                      provider.value === 'gitlab'
                        ? 'Personal access token (glpat-).'
                        : provider.value === 'bitbucket'
                          ? 'App password with repo access.'
                          : 'Personal access token for custom host.';

                    const handleSave = async () => {
                      await sc.saveToken(draft.trim());
                      setTokenDrafts({ ...tokenDrafts, [provider.value]: '' });
                    };

                    return (
                      <div className="settings-sc-row" key={provider.value}>
                        <div className="settings-sc-copy">
                          <span className={`settings-sc-brand-icon ${provider.value}`}>
                            {provider.value === 'gitlab' ? (
                              <GitlabBrandIcon />
                            ) : provider.value === 'bitbucket' ? (
                              <BitbucketBrandIcon />
                            ) : (
                              <GitBrandIcon />
                            )}
                          </span>
                          <div className="settings-sc-meta">
                            <div className="settings-sc-title-row">
                              <span className="settings-sc-provider-name">{provider.label}</span>
                              {isDefault && <span className="settings-sc-default-pill">Default</span>}
                              {sc.identity ? (
                                <span className="settings-sc-badge connected">
                                  <span className="settings-sc-dot" />
                                  Connected
                                </span>
                              ) : (
                                <span className="settings-sc-badge disconnected">Not connected</span>
                              )}
                            </div>
                            <span className="settings-sc-detail">
                              {sc.identity
                                ? `${sc.identity.login ? `@${sc.identity.login} · ` : ''}${sc.identity.source === 'oauth' ? 'OAuth' : 'Personal access token'}`
                                : providerDesc}
                            </span>
                          </div>
                        </div>

                        <div className="settings-sc-control">
                          {sc.identity ? (
                            <button
                              type="button"
                              className="settings-sc-disconnect-btn"
                              onClick={() => void sc.signOut()}
                            >
                              Sign out
                            </button>
                          ) : sc.signingIn ? (
                            <div className="settings-github-device-waiting">
                              <span className="settings-github-spinner" aria-hidden="true" />
                              <span>Saving token…</span>
                            </div>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', width: '100%' }}>
                              <div className="settings-sc-input-group">
                                <input
                                  type="password"
                                  placeholder={placeholder}
                                  value={draft}
                                  onChange={(e) =>
                                    setTokenDrafts({ ...tokenDrafts, [provider.value]: e.target.value })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && draft.trim() && !sc.signingIn) {
                                      void handleSave();
                                    }
                                  }}
                                  disabled={sc.signingIn}
                                  aria-label={`${provider.label} token`}
                                />
                                <button
                                  type="button"
                                  className="settings-primary"
                                  onClick={handleSave}
                                  disabled={sc.signingIn || !draft.trim()}
                                >
                                  {sc.signingIn ? 'Connecting…' : 'Connect'}
                                </button>
                              </div>
                              {sc.error && <span className="settings-sc-error-msg">{sc.error}</span>}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </Section>

                <Section title="AI commit message">
                  <SettingRow
                    title="Commit message agent"
                    detail="Writes commit messages from your diffs."
                  >
                    <Dropdown
                      options={commitAgentOptions}
                      value={activeScSettings.defaultCommitAgent || 'codex'}
                      onChange={(agentVal) =>
                        updateScSettings({ defaultCommitAgent: agentVal, defaultCommitModel: '' })
                      }
                      ariaLabel="Select commit message agent"
                    />
                  </SettingRow>

                  <SettingRow
                    title="Agent model"
                    detail={scLoadingModels ? 'Fetching models from CLI…' : 'Specific model used for commit message generation.'}
                  >
                    <Dropdown
                      options={commitModelOptions}
                      value={activeScSettings.defaultCommitModel || ''}
                      onChange={(modelVal) => updateScSettings({ defaultCommitModel: modelVal })}
                      disabled={scLoadingModels}
                      ariaLabel="Select model"
                    />
                  </SettingRow>

                  <SettingRow
                    title="Default base branch"
                    detail="For diffs and pull requests."
                  >
                    <input
                      type="text"
                      className="settings-input font-mono"
                      value={activeScSettings.baseBranch || 'main'}
                      onChange={(e) => updateScSettings({ baseBranch: e.target.value })}
                      placeholder="main"
                    />
                  </SettingRow>

                  <SettingRow
                    title="Branch prefix convention"
                    detail="For new agent branches."
                  >
                    <input
                      type="text"
                      className="settings-input font-mono"
                      value={activeScSettings.branchPrefix || 'feature/'}
                      onChange={(e) => updateScSettings({ branchPrefix: e.target.value })}
                      placeholder="feature/ or fix/"
                    />
                  </SettingRow>
                </Section>
              </>
            )}

            {activeTab === 'appearance' && (
              <>
                <Section title="Visual style">
                  <SettingRow title="Mode">
                    <div className="mode-picker" role="radiogroup" aria-label="Mode">
                      {([
                        { id: 'system' as const, label: 'System' },
                        { id: 'light' as const, label: 'Light' },
                        { id: 'dark' as const, label: 'Dark' },
                      ]).map(({ id, label }) => {
                        // System names the mode it resolved to, so the tooltip says what is on screen.
                        const name = id === 'system' && currentActiveTheme
                          ? `System (now ${currentActiveTheme.type === 'light' ? 'Light' : 'Dark'})`
                          : label;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="radio"
                            aria-checked={currentAppearance === id}
                            aria-label={name}
                            title={name}
                            className={`mode-swatch${currentAppearance === id ? ' selected' : ''}`}
                            onClick={() => appearance.set(id)}
                          >
                            {id === 'system' ? (
                              <>
                                <ModeMock tone="light" />
                                <ModeMock tone="dark" half />
                              </>
                            ) : (
                              <ModeMock tone={id} />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </SettingRow>
                  <SettingRow title="UI zoom" detail={`${currentZoom}%`}>
                    <div className="num-control">
                      <button className="num-btn" onClick={() => uiZoom.set(Math.max(50, currentZoom - 10))}>−</button>
                      <span className="num-val">{currentZoom}%</span>
                      <button className="num-btn" onClick={() => uiZoom.set(Math.min(200, currentZoom + 10))}>+</button>
                      <button className="num-btn-reset" onClick={() => uiZoom.set(100)}>Reset</button>
                    </div>
                  </SettingRow>
                  <SettingRow title="UI font size" detail={`${currentUiFontSize}px · app only`}>
                    <div className="num-control">
                      <button className="num-btn" onClick={() => uiFontSize.set(Math.max(12, currentUiFontSize - 1))} aria-label="Decrease UI font size">−</button>
                      <span className="num-val">{currentUiFontSize}px</span>
                      <button className="num-btn" onClick={() => uiFontSize.set(Math.min(20, currentUiFontSize + 1))} aria-label="Increase UI font size">+</button>
                      <button className="num-btn-reset" onClick={() => uiFontSize.set(14)}>Reset</button>
                    </div>
                  </SettingRow>
                  <SettingRow title="Match terminal font and color">
                    <Toggle label="Match terminal font and color" checked={currentMatchTerminalFont} onChange={matchTerminalFont.set} />
                  </SettingRow>
                  <SettingRow title="Accent color" detail={currentAccentColor ? `${currentAccentColor} · custom` : `${defaultAccentColor} · theme default`}>
                    <div className="accent-picker">
                      <label className="accent-color-input" title="Choose accent color">
                        <input
                          type="color"
                          value={displayedAccentColor}
                          onChange={(event) => accentColor.set(event.target.value)}
                          aria-label="Choose accent color"
                        />
                        <span style={{ backgroundColor: displayedAccentColor }} />
                      </label>
                      <div className="accent-swatches" aria-label="Accent color presets">
                        {accentPresets.map((preset) => (
                          <button
                            key={preset.value}
                            type="button"
                            className={classNames('accent-swatch', currentAccentColor === preset.value && 'selected')}
                            style={{ backgroundColor: preset.value }}
                            onClick={() => accentColor.set(preset.value)}
                            aria-label={preset.label}
                            title={preset.label}
                          />
                        ))}
                      </div>
                      {currentAccentColor && (
                        <button className="num-btn-reset" onClick={() => accentColor.set('')}>Theme default</button>
                      )}
                    </div>
                  </SettingRow>
                </Section>

                <Section title="Colour">
                  <SettingRow title="Vibrancy" detail={`${vibrancy}%`}>
                    <div className="grading-control">
                      <input type="range" min="50" max="200" step="5" value={vibrancy} onChange={(event) => uiVibrancy.set(Number(event.target.value))} aria-label="Vibrancy" />
                      <button className="num-btn-reset" onClick={() => uiVibrancy.set(100)} disabled={vibrancy === 100}>Reset</button>
                    </div>
                  </SettingRow>
                  <SettingRow title="Contrast" detail={`${contrast}%`}>
                    <div className="grading-control">
                      <input type="range" min="75" max="150" step="5" value={contrast} onChange={(event) => uiContrast.set(Number(event.target.value))} aria-label="Contrast" />
                      <button className="num-btn-reset" onClick={() => uiContrast.set(100)} disabled={contrast === 100}>Reset</button>
                    </div>
                  </SettingRow>
                </Section>

                <Section title="Background">
                  <SettingRow title="Custom background" detail="Display a custom image behind the interface.">
                    <div className="bg-actions">
                      {bgAssetUrl && <img className="bg-preview" src={bgAssetUrl} alt="Selected wallpaper" />}
                      <button className="bg-btn" onClick={chooseBackgroundImage}>
                        {bgPresent ? 'Change…' : 'Choose…'}
                      </button>
                      {bgPresent && (
                        <button className="bg-btn bg-btn-danger" onClick={removeBackgroundImage}>Remove</button>
                      )}
                    </div>
                  </SettingRow>
                  {/* Only meaningful once a background exists: with no image the
                      toggle is a no-op, since a custom background shows on
                      `enabled && a file is set`. Turning it off falls back to the
                      theme's own wallpaper, which is what the label promises. */}
                  {bgPresent && (
                    <SettingRow title="Show custom background" detail="Temporarily show the default theme wallpaper.">
                      <Toggle label="Show custom background" checked={bgEnabled} onChange={backgroundImageEnabled.set} />
                    </SettingRow>
                  )}
                  <SettingRow title="Blur" detail={`${bgBlur}px`}>
                    <input type="range" min="0" max="24" step="1" value={bgBlur} onChange={(event) => backgroundImageBlur.set(Number(event.target.value))} disabled={!bgPresent} />
                  </SettingRow>
                  <SettingRow title="Panel opacity" detail={glassOpacity === MIN_PANEL_OPACITY ? `${glassOpacity}% · Faint tint with sharp wallpaper` : glassOpacity === 100 ? '100% · Panels hide the wallpaper behind them' : `${glassOpacity}% · Lower to reveal more wallpaper`}>
                    <input type="range" min={MIN_PANEL_OPACITY} max="100" step="5" value={glassOpacity} onChange={(event) => backgroundGlassOpacity.set(Number(event.target.value))} disabled={!bgPresent || !bgEnabled} aria-label="Panel opacity" />
                  </SettingRow>
                </Section>
              </>
            )}

            {activeTab === 'models' && (
              <>
                <AgentAccountsSection />

                <Section title="API keys">
                  <SettingRow title="Provider" detail="For inline completion, voice and media.">
                    <SelectField value={provider} options={aiProviders.filter((item) => item.id !== 'local').map((item) => ({ id: item.id, label: item.label }))} onChange={(value) => setProvider(value as AiProviderId)} ariaLabel="AI provider connection" renderIcon={providerIcon} />
                  </SettingRow>

                  {providerDef.signIn === 'chatgpt' ? (
                    <ChatGptSignIn openUrl={openExternalUrl} onSignedInChange={handleChatGptSignedIn} />
                  ) : localProvider ? (
                    <>
                      <SettingRow title={providerDef.keyLabel}>
                        <input
                          value={localUrlInput}
                          onChange={(event) => setLocalUrlInput(event.target.value)}
                          placeholder={providerDef.keyPlaceholder}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              handleSaveLocalUrl(localUrlInput);
                            }
                          }}
                        />
                      </SettingRow>
                      <div className="settings-action-row">
                        <button className="settings-primary" onClick={() => handleSaveLocalUrl(localUrlInput)}>Save URL</button>
                        <button className="settings-secondary" onClick={handleResetLocalUrl}>Reset</button>
                      </div>
                    </>
                  ) : (
                    <>
                      <SettingRow title={providerDef.keyLabel} detail={keyExists ? 'Saved' : 'Not saved'}>
                        <input type="password" value={apiKeyInput} onChange={(event) => setApiKeyInput(event.target.value)} placeholder={keyExists ? 'Key saved in OS keychain' : providerDef.keyPlaceholder} />
                      </SettingRow>
                      {provider === 'kilocode' && !keyExists && (
                        <p className="shell-hint">
                          Free tier requires an API key from app.kilo.ai.
                        </p>
                      )}
                      <div className="settings-action-row">
                        <button className="settings-primary" onClick={() => void saveKey()} disabled={!apiKeyInput.trim()}>Save key</button>
                        <button className="settings-secondary" onClick={() => void clearKey()} disabled={!keyExists}>Clear key</button>
                        {providerDef.keyUrl && (
                          <button className="settings-link-button" onClick={() => openExternalUrl(providerDef.keyUrl)}>
                            {provider === 'kilocode' ? 'Create a free Kilo account' : 'Open provider'}
                          </button>
                        )}
                      </div>
                    </>
                  )}

                </Section>

                <CustomProvidersSection />

                <JevConnectionSection />

                <Section title="Inline completion">
                  <SettingRow title="Ghost text">
                    <Toggle label="Toggle ghost text" checked={completionEnabled} onChange={aiGhostTextEnabled.set} />
                  </SettingRow>
                  <SettingRow title="Provider">
                    <SelectField value={completionProvider} options={aiProviders.map((item) => ({ id: item.id, label: item.label }))} onChange={aiCompletionProvider.set} ariaLabel="Completion provider" renderIcon={providerIcon} />
                  </SettingRow>
                  <SettingRow title="Model">
                    <ModelSelect
                      value={completionModel}
                      models={completionModels}
                      onChange={(value) => aiCompletionModelByProvider.update((map) => ({ ...map, [completionProvider]: value }))}
                      label="Completion model"
                      renderIcon={() => providerIcon(completionProvider)}
                    />
                  </SettingRow>
                  <div className="settings-action-row">
                    <button className="settings-secondary" onClick={() => void loadCompletionLiveModels(completionProvider, true)} disabled={modelLoading}>
                      {modelLoading ? 'Refreshing...' : 'Refresh models'}
                    </button>
                  </div>
                </Section>

                <MediaGenerationSection />

                <Section title="Local Speech-to-Text (STT)">
                  <p className="shell-hint">
                    Private and offline.
                  </p>
                  <div className="local-models-list">
                    {localModelsLoading && localModels.length === 0 ? (
                      <div style={{ color: 'var(--text-muted)', fontSize: '13px' }}>Loading catalog...</div>
                    ) : (
                      localModels.filter(m => m.category === 'stt').map(model => (
                        <LocalModelCard
                          key={model.id}
                          model={model}
                          progressInfo={downloadProgress[model.id]}
                          onDownload={handleDownloadModel}
                          onCancel={handleCancelDownload}
                          onDelete={handleDeleteModel}
                        />
                      ))
                    )}
                  </div>
                </Section>
                <Section title="Local Text-to-Speech (TTS)">
                  <p className="shell-hint">
                    Private and offline.
                  </p>
                  <div className="local-models-list">
                    {localModels.filter(m => m.category === 'tts').map(model => (
                      <LocalModelCard
                        key={model.id}
                        model={model}
                        progressInfo={downloadProgress[model.id]}
                        onDownload={handleDownloadModel}
                        onCancel={handleCancelDownload}
                        onDelete={handleDeleteModel}
                      />
                    ))}
                  </div>
                </Section>
              </>
            )}

            {activeTab === 'voice-history' && <VoiceHistoryPanel />}

            {activeTab === 'voice' && (
              <>
                <LiveVoiceSection />
                <ReadAloudSection />
                <Section title="Voice input">
                  <SettingRow title="Provider">
                    <SelectField value={voiceInput} options={[...voiceInputProviders, ...aiProviders.filter((item) => item.custom).map((item) => ({ id: item.id as VoiceInputProviderId, label: item.label }))]} onChange={voiceInputProvider.set} ariaLabel="Voice input provider" renderIcon={providerIcon} />
                  </SettingRow>
                  {voiceInputUsesModelTranscription(voiceInput) && (
                    <>
                      {voiceInput === 'fish' && <p className="shell-hint">Dictation uses the Fish Audio API key saved under Read aloud.</p>}
                      <SettingRow title="Transcription model" detail={selectedVoiceInputModel?.description || undefined}>
                        <ModelSelect
                          value={voiceInputModel}
                          models={voiceInputModels}
                          onChange={(value) => setVoiceInputModel(voiceInput as Exclude<VoiceInputProviderId, 'webspeech'>, value)}
                          label="Voice input model"
                        />
                      </SettingRow>
                      <div className="settings-action-row">
                        <button className="settings-secondary" onClick={() => void loadSttModels(voiceInput, true)} disabled={sttModelLoading}>
                          {sttModelLoading ? 'Refreshing...' : 'Refresh models'}
                        </button>
                      </div>
                    </>
                  )}
                  <SettingRow
                    title="Smart voice detection"
                    detail="Filters background noise."
                  >
                    <Toggle label="Toggle smart voice detection" checked={smartVad} onChange={smartVadEnabled.set} />
                  </SettingRow>
                </Section>

                <Section title="Dictation">
                  <SettingRow
                    title="Hotkey"
                    detail={`Tap to start and stop. ${formatShortcutLabel('Ctrl+Esc')} cancels.`}
                  >
                    <kbd>{formatShortcutLabel(findShortcutKeys(shortcuts, 'transcribeToTerminal'))}</kbd>
                  </SettingRow>
                  <SettingRow
                    title="Send after transcribing"
                    detail="Presses Enter in terminals."
                  >
                    <Toggle label="Toggle send after transcribing" checked={transcriptionSend} onChange={transcriptionAutoSend.set} />
                  </SettingRow>
                </Section>

                <Section title="Voice refinement">
                  <SettingRow
                    title="Refinement"
                    detail="Cleans up dictated text. The text is sent to the provider below, or to another you set up if it fails."
                  >
                    <Toggle label="Toggle voice refinement" checked={voiceRefinement} onChange={voiceRefinementEnabled.set} />
                  </SettingRow>
                  <SettingRow
                    title="Custom vocabulary"
                    detail="Separate with commas. Use “heard -> correct” for fixes."
                  >
                    <input
                      value={vocabulary}
                      onChange={(event) => dictationVocabulary.set(event.target.value)}
                      placeholder="space cron -> Spacron, Parakeet, onnxruntime"
                      spellCheck={false}
                    />
                  </SettingRow>
                  <SettingRow title="Provider">
                    <SelectField value={refinementProvider} options={aiProviders.map((item) => ({ id: item.id, label: item.label }))} onChange={voiceAiProvider.set} ariaLabel="Voice refinement provider" renderIcon={providerIcon} />
                  </SettingRow>
                  <SettingRow title="Model">
                    <ModelSelect value={refinementModel} models={refinementModels} onChange={(value) => setVoiceAiModel(refinementProvider, value)} label="Voice refinement model" renderIcon={() => providerIcon(refinementProvider)} />
                  </SettingRow>
                  <div className="settings-action-row">
                    <button className="settings-secondary" onClick={() => void loadLiveModels(refinementProvider, true)} disabled={modelLoading}>
                      {modelLoading ? 'Refreshing...' : 'Refresh models'}
                    </button>
                  </div>
                </Section>

                <Section title="Notifications">
                  <SettingRow
                    title="Agent result nudge"
                    detail="A chime when an agent finishes or needs you."
                  >
                    <Toggle label="Toggle agent result nudge" checked={announceCompletions} onChange={announceAgentCompletions.set} />
                  </SettingRow>
                </Section>
              </>
            )}

            {activeTab === 'terminal' && (
              <>
                <Section title="Default shell">
                  <div className="shell-cards">
                    {availableShells.length === 0 ? (
                      <div className="shell-loading">Detecting shells…</div>
                    ) : (
                      availableShells.map((sh) => {
                        const basename = sh.program.split(/[\/\\]/).pop() ?? sh.program;
                        const lc = basename.toLowerCase();
                        const isSelected = shell === sh.program || (shell === '' && sh === availableShells[0]);
                        const icon = lc.includes('pwsh') || lc.includes('powershell')
                          ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="3" width="20" height="18" rx="3"/><polyline points="8,9 4,12 8,15"/><line x1="12" y1="15" x2="20" y2="15"/></svg>
                          : lc.includes('cmd')
                          ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="3" width="20" height="18" rx="3"/><path d="M6 9l4 3-4 3"/><line x1="14" y1="15" x2="18" y2="15"/></svg>
                          : lc.includes('bash') || lc.includes('zsh') || lc.includes('sh')
                          ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="3" width="20" height="18" rx="3"/><path d="M8 8l4 4-4 4"/><line x1="14" y1="16" x2="18" y2="16"/></svg>
                          : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="3" width="20" height="18" rx="3"/><circle cx="12" cy="12" r="3"/></svg>;
                        return (
                          <button
                            key={sh.program}
                            type="button"
                            className={`shell-card${isSelected ? ' selected' : ''}`}
                            onClick={() => terminalShell.set(sh.program)}
                          >
                            <span className="shell-icon">{icon}</span>
                            <div className="shell-info">
                              <span className="shell-name">{basename}</span>
                              <span className="shell-path">{sh.program}</span>
                            </div>
                            {isSelected && (
                              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                                <path d="M2 7l3.5 3.5 6.5-7" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
                              </svg>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                  <p className="shell-hint">Applies to new and active terminal sessions.</p>
                </Section>

                <Section title="Appearance">
                  <SettingRow title="Font size" detail={`${termFontSize}px`}>
                    <div className="num-control">
                      <button className="num-btn" onClick={() => terminalFontSize.set(Math.max(9, termFontSize - 1))}>−</button>
                      <span className="num-val">{termFontSize}</span>
                      <button className="num-btn" onClick={() => terminalFontSize.set(Math.min(28, termFontSize + 1))}>+</button>
                    </div>
                  </SettingRow>
                  <SettingRow title="Cursor">
                    <SelectField
                      value={cursorStyle}
                      options={[
                        { id: 'bar', label: 'Bar' },
                        { id: 'block', label: 'Block' },
                        { id: 'underline', label: 'Underline' },
                      ]}
                      onChange={terminalCursorStyle.set}
                      ariaLabel="Terminal cursor"
                    />
                  </SettingRow>
                  <SettingRow title="Renderer" detail="Canvas is recommended.">
                    <SelectField
                      value={renderer}
                      options={[
                        { id: 'dom', label: 'DOM' },
                        { id: 'canvas', label: 'Canvas' },
                        { id: 'webgl', label: 'WebGL' },
                      ]}
                      onChange={(value) => terminalRenderer.set(value as 'webgl' | 'canvas' | 'dom')}
                      ariaLabel="Terminal renderer"
                    />
                  </SettingRow>
                  <SettingRow title="Scrollback" detail={`${scrollback.toLocaleString()} lines`}>
                    <div className="num-control">
                      <button className="num-btn" onClick={() => terminalScrollback.set(Math.max(100, scrollback - 1000))}>−</button>
                      <span className="num-val" style={{ minWidth: 54 }}>{scrollback.toLocaleString()}</span>
                      <button className="num-btn" onClick={() => terminalScrollback.set(Math.min(100000, scrollback + 1000))}>+</button>
                    </div>
                  </SettingRow>
                </Section>
              </>
            )}

            {activeTab === 'agents' && (
              <>
                <Section title="Folder trust">
                  <SettingRow
                    title="Trust this project when launching agents"
                    detail={currentProjectId ? 'Agents load this project\'s settings without asking.' : 'Open a project to change this.'}
                  >
                    <Toggle
                      label="Trust this project when launching agents"
                      checked={currentProjectId ? currentAgentWorkspaceTrustOverrides[currentProjectId] !== false : false}
                      disabled={!currentProjectId}
                      onChange={(enabled) => {
                        if (!currentProjectId) return;
                        agentWorkspaceTrustOverrides.update((overrides) => ({ ...overrides, [currentProjectId]: enabled }));
                      }}
                    />
                  </SettingRow>
                </Section>

                {SHOW_CHAT_THREAD_SETTINGS && <Section title="Running out of usage">
                  <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
                    Automatically transfer in-progress work to another agent before usage limits are reached.
                  </p>
                  <SettingRow
                    title="Hand work over before the limit"
                    detail="Safely commit and hand over tasks before hitting rate limits."
                  >
                    <Toggle
                      label="Toggle handing agent work over on usage limits"
                      checked={currentAgentFailover}
                      onChange={agentFailover.set}
                    />
                  </SettingRow>
                  <details className="handoff-options">
                    <summary>Handoff options</summary>
                    <SettingRow
                      title="Move the work at"
                      detail={`Trigger handover when remaining quota reaches ${currentFailoverHeadroom}%.`}
                    >
                      <input
                        type="range"
                        min="1"
                        max="99"
                        step="1"
                        value={currentFailoverHeadroom}
                        disabled={!currentAgentFailover}
                        aria-label="Usage left at which work is handed over"
                        onChange={(event) => agentFailoverHeadroomPercent.set(Number(event.target.value))}
                      />
                    </SettingRow>
                    <SettingRow
                      title="Allow switching to a different CLI"
                      detail="Fall back to an alternative CLI if same-CLI accounts are exhausted."
                    >
                      <Toggle
                        label="Toggle handing agent work to a different CLI"
                        checked={currentFailoverCrossProvider}
                        onChange={agentFailoverCrossProvider.set}
                      />
                    </SettingRow>
                    <SettingRow
                      title="Continue with"
                      detail="Choose an agent or let Spacron choose. The agent needs a signed-in account with enough quota."
                    >
                      <Dropdown
                        ariaLabel="Agent to continue the work"
                        options={failoverAgentOptions}
                        value={currentFailoverSuccessor}
                        onChange={agentFailoverSuccessor.set}
                        disabled={!currentAgentFailover}
                      />
                    </SettingRow>
                    <SettingRow
                      title="Continue in"
                      detail="Moving to the project checkout brings in worktree changes. Moving out requires a clean project checkout."
                    >
                      <Dropdown
                        options={[
                          { value: 'current', label: 'Current checkout' },
                          { value: 'main', label: 'Main project checkout' },
                          { value: 'isolated', label: 'Isolated worktree' },
                        ]}
                        ariaLabel="Checkout to continue the work in"
                        value={currentFailoverCheckout}
                        onChange={(value) => agentFailoverCheckout.set(value as AgentFailoverCheckout)}
                        disabled={!currentAgentFailover}
                      />
                    </SettingRow>
                  </details>
                </Section>}

                <Section title="Power">
                  <SettingRow
                    title="Keep computer awake"
                   
                  >
                    <Dropdown
                      options={[
                        { value: 'on', label: 'On' },
                        { value: 'agent', label: 'Agent' },
                        { value: 'off', label: 'Off' },
                      ]}
                      value={currentKeepAwakeMode}
                      onChange={(value) => {
                        const mode = value as 'on' | 'agent' | 'off';
                        keepAwakeMode.set(mode);
                        keepSystemAwake.set(mode === 'agent');
                      }}
                    />
                  </SettingRow>
                  {currentKeepAwakeMode !== 'off' && (
                    <p
                      className="shell-hint"
                      style={{
                        marginTop: 0,
                        marginBottom: 0,
                        color: keepAwake.error
                          ? 'var(--warning)'
                          : keepAwake.holding
                          ? 'var(--success)'
                          : undefined,
                      }}
                    >
                      {keepAwake.error
                        ? `Couldn't hold the system awake: ${keepAwake.error}`
                        : !keepAwake.supported
                        ? 'This platform has no sleep inhibitor Spacron can use.'
                        : keepAwake.holding
                          ? currentKeepAwakeMode === 'on'
                            ? 'Holding the system awake continuously.'
                            : `Holding the system awake for ${keepAwake.workingAgents} agent${keepAwake.workingAgents === 1 ? '' : 's'} working.`
                        : currentKeepAwakeMode === 'on'
                          ? 'The system will stay awake continuously.'
                          : 'Idle, with nothing held. The hold is taken when an agent starts a turn.'}
                    </p>
                  )}
                </Section>

                <DynamicModelsAndIdleUpdatesSection />

                {SHOW_CHAT_THREAD_SETTINGS && <Section title="Long-running work">
                  <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
                    Threads that go quiet stop competing for attention. Auto-settle drops an idle thread
                    out of the active list after a quiet period — T3 Code's "Working section" equivalent.
                    Settled threads are one click from resumption, so nothing is lost: they just stop
                    reading as "in flight". The idle threshold is deliberately long; a thread still
                    producing output keeps its activity advancing and stays active.
                  </p>
                  <SettingRow
                    title="Auto-settle idle threads"
                    detail={`Threads idle for ${Math.round(currentAutoSettleIdleMs / 60000)} minutes settle out of the active list.`}
                  >
                    <Toggle
                      label="Toggle auto-settle idle threads"
                      checked={currentAutoSettleEnabled}
                      onChange={autoSettleEnabled.set}
                    />
                  </SettingRow>
                  <SettingRow
                    title="Idle threshold"
                    detail="Minutes of inactivity before a thread settles."
                  >
                    <input
                      type="range"
                      min="1"
                      max="120"
                      step="1"
                      value={currentAutoSettleIdleMs / 60000}
                      disabled={!currentAutoSettleEnabled}
                      aria-label="Auto-settle idle threshold in minutes"
                      onChange={(event) => autoSettleIdleMs.set(Number(event.target.value) * 60000)}
                    />
                  </SettingRow>
                </Section>}

                <Section title="Browser">
                  <SettingRow
                    title="In-app browser"
                    detail="Agents can control Spacron's browser."
                  >
                    <Toggle label="Toggle in-app browser control" checked={currentAgentPreviewBrowser} onChange={agentPreviewBrowser.set} />
                  </SettingRow>
                  <SettingRow
                    title="Show agent cursor"
                   
                  >
                    <Toggle label="Show agent cursor" checked={currentShowAgentBrowserCursor} onChange={showAgentBrowserCursor.set} />
                  </SettingRow>
                  <SettingRow
                    title="Show browser in right sidebar"
                    detail="When off, agents browse in the background."
                  >
                    <Toggle
                      label="Toggle auto-showing agent browser in right sidebar"
                      checked={currentAgentBrowserAutoShow}
                      disabled={!currentAgentPreviewBrowser}
                      onChange={agentBrowserAutoShow.set}
                    />
                  </SettingRow>
                </Section>

                <Section title="Computer use">
                  <SettingRow
                    title="Allow computer use"
                    detail={
                      computerUseAvailable === false
                        ? 'Not available in this session. On Linux, Wayland does not let one app control another: sign in with an X11 (Xorg) session to use it.'
                        : `Agents can use your desktop apps.${computerUseSetupHint()}`
                    }
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <button
                        type="button"
                        className={`settings-dropdown-toggle-btn${computerUseExpanded ? ' open' : ''}`}
                        onClick={() => setComputerUseExpanded((prev) => !prev)}
                        aria-expanded={computerUseExpanded}
                        aria-label={computerUseExpanded ? 'Collapse computer use details' : 'Show computer use details'}
                        title={computerUseExpanded ? 'Collapse details' : 'Show details'}
                      >
                        <span>{computerUseExpanded ? 'Hide details' : 'Show details'}</span>
                        <svg
                          className={`settings-dropdown-chevron${computerUseExpanded ? ' open' : ''}`}
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="m6 9 6 6 6-6" />
                        </svg>
                      </button>
                      <Toggle
                        label="Toggle computer use"
                        checked={currentComputerUse && computerUseAvailable === true}
                        disabled={computerUseAvailable !== true}
                        onChange={computerUse.set}
                      />
                    </div>
                  </SettingRow>
                  {computerUseAvailable === true && currentComputerUse && (
                    <SettingRow
                      title="Full access"
                      detail="Use any window without asking. Payments, passwords and account access still ask. Ctrl+Alt+Esc stops it."
                    >
                      <Toggle
                        label="Toggle full access for computer use"
                        checked={currentComputerUseFullAccess}
                        onChange={computerUseFullAccess.set}
                      />
                    </SettingRow>
                  )}
                  {computerUseExpanded && (
                    <div className="settings-computer-use-dropdown">
                      <p className="shell-hint" style={{ margin: '14px 28px 6px', padding: 0 }}>
                        Allows agents to view and control desktop apps with your permission. Press <kbd>{formatShortcutLabel('Ctrl+Alt+Esc')}</kbd> anytime to revoke.
                      </p>
                      <ComputerUseDetails />
                    </div>
                  )}
                </Section>

                <Section title="Agents">
                  <SettingRow
                    title="Token saver"
                    detail="Shorter instructions and no follow-up suggestions. Applies to newly started agents."
                  >
                    <Toggle label="Toggle token saver" checked={currentTokenSaver} onChange={tokenSaver.set} />
                  </SettingRow>
                  <SettingRow
                    title="Auto-compact"
                    detail="Summarise the conversation at this size. Claude Code and Codex use it from their next start."
                  >
                    <LongChatLimitControl
                      store={autoCompactLimit}
                      presets={AUTO_COMPACT_LIMITS}
                      minK={AUTO_COMPACT_MIN_K}
                      maxK={AUTO_COMPACT_MAX_K}
                      offLabel="Agent default"
                      startAt={150_000}
                      name="Auto-compact size"
                    />
                  </SettingRow>
                  <SettingRow
                    title="Auto-compact for Claude Code"
                    detail="Applies from its next start."
                  >
                    <LongChatLimitControl
                      store={claudeAutoCompactLimit}
                      presets={AUTO_COMPACT_LIMITS}
                      minK={AUTO_COMPACT_MIN_K}
                      maxK={AUTO_COMPACT_MAX_K}
                      offLabel="Same as Auto-compact"
                      startAt={200_000}
                      name="Claude Code auto-compact size"
                    />
                  </SettingRow>
                  <SettingRow
                    title="Long conversation warning"
                    detail="Offer a new chat at this size. Agents covered by Auto-compact are not warned."
                  >
                    <LongChatLimitControl />
                  </SettingRow>
                  <SettingRow
                    title="Agent status hooks"
                    detail="Know when Claude Code finishes or needs you."
                  >
                    <Toggle
                      label="Enable Claude agent status hooks"
                      checked={currentAgentStatusHooksEnabled}
                      onChange={agentStatusHooksEnabled.set}
                    />
                  </SettingRow>
                  <SettingRow
                    title="Auto-generate tab titles"
                    detail="From the first prompt."
                  >
                    <Toggle
                      label="Auto-generate agent tab titles"
                      checked={currentAgentAutoGenerateTitles}
                      onChange={agentAutoGenerateTitles.set}
                    />
                  </SettingRow>
                  <AgentsPane />
                </Section>

                <Section title="Codex">
                  <SettingRow
                    title="Run each Codex terminal on its own server"
                    detail="Windows only."
                  >
                    <Toggle
                      label="Run each Codex terminal on its own server"
                      checked={currentAgentCodexOwnServer}
                      onChange={agentCodexOwnServer.set}
                    />
                  </SettingRow>
                  <SettingRow
                    title="Warn when a Codex tab may share a server"
                    detail="When Codex runs without --no-daemon on Windows."
                  >
                    <Toggle
                      label="Warn when a Codex tab may share a server"
                      checked={currentAgentWarnCodexSharedServer}
                      onChange={agentWarnCodexSharedServer.set}
                    />
                  </SettingRow>
                </Section>

                <Section title="Coding CLI agents">
                  <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
                    Add your own agent CLI.
                  </p>

                  <div className="agent-list">
                    {/* Custom Agents */}
                    {$customAgents.map((agent) => (
                      <div className="agent-row" key={agent.id}>
                        <span className="agent-row-icon" aria-hidden="true">
                          <AgentBrandMark command={agent.command} name={agent.name} />
                        </span>
                        <div className="agent-meta">
                          <div className="agent-name-row">
                            <span className="agent-name">{agent.name}</span>
                          </div>
                          <code className="agent-cmd">{agent.command}</code>
                        </div>
                        <label className="agent-rules-toggle" title="Reads a CLAUDE.md / AGENTS.md rules file at startup">
                          <input
                            type="checkbox"
                            checked={agent.readsRulesFile}
                            onChange={(e) => updateCustomAgent(agent.id, { readsRulesFile: e.target.checked })}
                          />
                          <span>Rules file</span>
                        </label>
                        <button
                          type="button"
                          className="agent-remove"
                          onClick={() => handleRemoveCustomAgent(agent.id, agent.name)}
                          aria-label={`Remove ${agent.name}`}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 6h18M8 6V4h8v2m-1 0v14H9V6"/></svg>
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Add Agent Form Container */}
                  <div className="agent-add-container">
                    <h4 className="agent-add-title">Add Custom Agent</h4>
                    
                    <div className="agent-add-fields">
                      <input
                        className="agent-input agent-input-name"
                        type="text"
                        placeholder="Name (e.g. Aider)"
                        value={newAgentName}
                        onChange={(e) => setNewAgentName(e.target.value)}
                        maxLength={40}
                      />
                      <input
                        className="agent-input agent-input-cmd"
                        type="text"
                        placeholder="Launch command (e.g. aider --no-auto-commits)"
                        value={newAgentCommand}
                        onChange={(e) => setNewAgentCommand(e.target.value)}
                        maxLength={200}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleAddCustomAgent(); }}
                      />
                      <button className="agent-add-btn" type="button" onClick={handleAddCustomAgent}>Add agent</button>
                    </div>

                    <label className="agent-rules-row">
                      <input
                        type="checkbox"
                        checked={newAgentReadsRules}
                        onChange={(e) => {
                          rulesTouched.current = true;
                          setNewAgentReadsRules(e.target.checked);
                        }}
                      />
                      <span>This CLI reads a <code>CLAUDE.md</code> / <code>AGENTS.md</code> rules file at startup</span>
                    </label>
                    {SHOW_ACP_REGISTRY_SECTION && <label className="agent-rules-row">
                      <input
                        type="checkbox"
                        checked={newAgentSupportsAcp}
                        onChange={(e) => setNewAgentSupportsAcp(e.target.checked)}
                      />
                      <span>This command speaks ACP and can be selected by Chat mode</span>
                    </label>}
                    {SHOW_ACP_REGISTRY_SECTION && newAgentSupportsAcp && (
                      <input
                        className="agent-input"
                        type="text"
                        placeholder="Optional ACP Registry agent id"
                        value={newAgentRegistryId}
                        onChange={(e) => setNewAgentRegistryId(e.target.value)}
                        maxLength={128}
                      />
                    )}

                    {/* What the check concluded, and on what basis — a pre-filled
                        box with no stated reason is just a guess the user can't
                        audit. */}
                    {(rulesDetecting || rulesDetection) && (
                      <p className={`agent-rules-detect${rulesDetecting ? ' checking' : ''}`}>
                        {rulesDetecting ? (
                          <>Checking <code>{newAgentCommand.trim().split(/\s+/)[0]}</code>…</>
                        ) : rulesDetection?.source === 'known' ? (
                          <>
                            Detected: <code>{rulesDetection.executable}</code> is a CLI Spacron already
                            knows reads these files, so the brief goes in the file.
                          </>
                        ) : rulesDetection?.source === 'probe' && rulesDetection.readsRulesFile ? (
                          <>Detected: {rulesDetection.evidence}, so the brief goes in the file.</>
                        ) : rulesDetection?.source === 'probe' ? (
                          <>
                            Checked <code>{rulesDetection.executable}</code>: nothing in its help or its
                            program files names a rules file, so the brief will be pasted into its prompt
                            instead. Tick the box if you know it reads one.
                          </>
                        ) : (
                          <>
                            Couldn&apos;t check ({rulesDetection?.error}), so it is left unticked and the brief gets
                            pasted. Tick the box if this CLI reads a rules file.
                          </>
                        )}
                      </p>
                    )}

                    {agentFormError && (
                      <p className="agent-error">{agentFormError}</p>
                    )}
                  </div>
                </Section>

                {SHOW_ACP_REGISTRY_SECTION && <Section title="Managed installs">
                  <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
                    Agents from the ACP registry can be installed and managed directly.
                  </p>
                  <ManagedAgentInstalls />
                </Section>}

                {SHOW_ACP_REGISTRY_SECTION && <Section title="ACP Registry">
                  <p className="shell-hint" style={{ marginTop: 0, marginBottom: '14px' }}>
                    Use ACP-capable agents in Chat mode with their own models and credentials.
                  </p>
                  <SettingRow
                    title="Enable ACP agents in Chat"
                    detail="When enabled, ACP-capable local commands appear in the Chat agent/model picker."
                  >
                    <Toggle
                      label="Toggle ACP Chat agents"
                      checked={acpRegistryOn}
                      onChange={acpRegistryEnabled.set}
                    />
                  </SettingRow>
                  <div className="agent-add-container" style={{ marginTop: '12px' }}>
                    <div className="agent-name-row" style={{ justifyContent: 'space-between' }}>
                      <h4 className="agent-add-title">Official registry</h4>
                      <button className="agent-add-btn" type="button" onClick={() => void loadAcpAgents()} disabled={acpLoading}>
                        {acpLoading ? 'Loading…' : acpAgents.length ? 'Refresh' : 'Browse registry'}
                      </button>
                    </div>
                    {acpError && <p className="shell-hint" style={{ color: 'var(--error)' }}>{acpError}</p>}
                    {acpAgents.length > 0 && (
                      <div className="agent-list">
                        {acpAgents.slice(0, 40).map((agent) => {
                          const distribution = agent.distribution[0];
                          const command = commandForAcpDistribution(distribution);
                          const added = $customAgents.some((entry) => entry.registryId === agent.id);
                          return (
                            <div className="agent-row" key={`${agent.id}:${agent.version}`}>
                              <span className="agent-row-icon" aria-hidden="true"><AgentBrandMark command={command} name={agent.name} /></span>
                              <div className="agent-meta">
                                <div className="agent-name-row"><span className="agent-name">{agent.name}</span></div>
                                <code className="agent-cmd">{command}</code>
                              </div>
                              <button
                                type="button"
                                className="agent-add-btn"
                                disabled={added}
                                onClick={() => {
                                  setNewAgentName(agent.name);
                                  setNewAgentCommand(command);
                                  setNewAgentRegistryId(agent.id);
                                  setNewAgentSupportsAcp(true);
                                  showToast('Review the local command, then add it below.', 'info');
                                }}
                              >
                                {added ? 'Added' : 'Use command'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {$customAgents.filter((agent) => agent.supportsAcp).map((agent) => (
                    <SettingRow
                      key={`acp-${agent.id}`}
                      title={agent.name}
                      detail={agent.command}
                    >
                      <div style={{ display: 'flex', gap: '12px', alignItems: 'center', justifyContent: 'flex-end' }}>
                        <FavouriteStar command={agent.command} name={agent.name} />
                        <Toggle
                          label={`Toggle ACP for ${agent.name}`}
                          checked={!disabledAcpCommands.includes(agent.command.toLowerCase())}
                          onChange={(enabled) => setAcpCommandEnabled(agent.command, enabled)}
                        />
                      </div>
                    </SettingRow>
                  ))}
                </Section>}

                <Section title="Local ACP">
                  <SettingRow
                    title="Discover local ACP agents"
                    detail="Adds compatible installed agents to Chat."
                  >
                    <Toggle
                      label="Enable local ACP agents"
                      checked={acpRegistryOn}
                      onChange={(enabled) => {
                        acpRegistryEnabled.set(enabled);
                        if (enabled) void refreshUsage();
                      }}
                    />
                  </SettingRow>
                  <AntigravityRuntimeRow />
                  {localAcpEntry ? (
                    <>
                      <SettingRow title="Configure a local ACP command">
                        <Dropdown
                          ariaLabel="Agent for a local ACP command"
                          value={localAcpEntry.command}
                          onChange={setLocalAcpAgent}
                          options={localAcpCandidates.map(({ command, name }) => ({ value: command, label: name }))}
                        />
                      </SettingRow>
                      <SettingRow title="Local ACP command" detail={localAcpEntry.name}>
                        <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          <form
                            key={localAcpKey}
                            style={{ display: 'flex', gap: '8px', minWidth: 0 }}
                            onSubmit={(event) => {
                              event.preventDefault();
                              const command = new FormData(event.currentTarget).get('command');
                              setAcpCommandOverride(localAcpEntry.command, typeof command === 'string' ? command : '');
                            }}
                          >
                            <input
                              type="text"
                              name="command"
                              style={{ width: 'min(260px, 100%)', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--text-primary)' }}
                              defaultValue={$acpCommandOverrides[localAcpKey] ?? ''}
                              placeholder="Enter the agent's ACP launch command"
                              aria-label={`ACP command for ${localAcpEntry.name}`}
                            />
                            <button type="submit" className="settings-secondary">Save</button>
                          </form>
                          <Toggle
                            label={`Enable ${localAcpEntry.name} in Chat`}
                            checked={!disabledAcpCommands.includes(localAcpKey)}
                            onChange={(enabled) => setAcpCommandEnabled(localAcpEntry.command, enabled)}
                          />
                        </div>
                      </SettingRow>
                    </>
                  ) : <p className="shell-hint">No detected agents need a manual ACP command.</p>}
                </Section>
              </>
            )}

            {activeTab === 'browser' && <BrowserSettingsSection />}

            {activeTab === 'computer-agent' && <ComputerAgentSettingsPane onOpenTab={setActiveTab} />}

            {activeTab === 'chat' && <ChatSettingsPane onOpenAgents={() => setActiveTab('agents')} />}

            {activeTab === 'orchestrator' && <OrchestratorSettingsPane />}
            {activeTab === 'mcp' && <McpSettingsPane />}
            {activeTab === 'stats' && <UsageStatsPane />}
            {activeTab === 'operations' && <OperationsSettingsPane projects={openProjectList} />}

            {activeTab === 'shortcuts' && (
              <>
                <Section title="Keyboard shortcuts">
                  <ShortcutEditor 
                    shortcuts={shortcuts} 
                    onUpdate={updateShortcut} 
                    onDelete={handleDeleteShortcut} 
                  />
                </Section>
                <Section title="Add custom navigation shortcut">
                  <div className="custom-shortcut-form">
                    <div style={{ display: 'flex', gap: '10px' }}>
                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <span style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: 500 }}>Label / Name</span>
                        <input 
                          type="text" 
                          placeholder="e.g. Jump to Editor"
                          value={customLabel}
                          onChange={(e) => setCustomLabel(e.target.value)} 
                          style={{
                            background: 'var(--bg-secondary)',
                            border: '1px solid var(--border)',
                            borderRadius: '6px',
                            color: 'var(--text-primary)',
                            padding: '6px 10px',
                            fontSize: '13px',
                            outline: 'none'
                          }}
                        />
                      </div>
                      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <span style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: 500 }}>Key Combination</span>
                        <ShortcutKeyInput
                          value={customKeys}
                          onChange={setCustomKeys}
                          allowClear
                          ariaLabel="Custom key combination"
                        />
                      </div>
                    </div>
                    
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      <span style={{ fontSize: '11px', color: 'var(--text-secondary)', fontWeight: 500 }}>Application Action</span>
                      <Dropdown
                        options={actionOptions}
                        value={customAction}
                        onChange={(val) => setCustomAction(val)}
                        placeholder="Select an action…"
                        ariaLabel="Application Action"
                      />
                    </div>

                    <button 
                      type="button"
                      className="settings-primary" 
                      onClick={handleAddShortcut}
                      style={{
                        alignSelf: 'flex-start',
                        marginTop: '4px',
                        padding: '6px 14px',
                        fontSize: '12px',
                        borderRadius: '6px',
                        cursor: 'pointer'
                      }}
                    >
                      Add Shortcut
                    </button>
                  </div>
                </Section>
                <div className="settings-footer-actions">
                  <button className="settings-secondary" onClick={() => userShortcuts.set(defaultShortcuts.map((s) => ({ ...s })))}>Reset shortcuts</button>
                </div>
              </>
            )}

            {activeTab === 'automations' && <AutomationSettingsSection />}
            {activeTab === 'bots' && <BotSettingsSection onOpenBots={onclose} />}
            {activeTab === 'environments' && <ConnectionsSettings />}
            {activeTab === 'cleanup' && (
              <WorkspaceCleanupSection onCloseSettings={onclose} />
            )}

            {activeTab === 'about' && (
              <>
                <Section title="App">
                  <SettingRow
                    searchKey="version"
                    title={
                      <span className="settings-about-title">
                        Version
                        <code className="settings-about-version">{packageJson.version}</code>
                      </span>
                    }
                    detail={
                      downloading
                        ? `Downloading update (${progress}%)…`
                        : update
                          ? `Update available: v${update.version}.`
                          : checking || checkingAgents
                            ? 'Checking for updates…'
                            : updateMessage || 'For Spacron and your coding agents.'
                    }
                  >
                    <div className="settings-about-actions">
                      {update && (
                        <button
                          type="button"
                          className="settings-primary settings-about-btn"
                          onClick={() => void installUpdate()}
                          disabled={downloading}
                        >
                          {downloading ? `Installing ${progress}%` : 'Download'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="settings-secondary settings-about-btn"
                        onClick={() => void checkUpdates()}
                        disabled={checking || checkingAgents}
                      >
                        {checking || checkingAgents ? 'Checking…' : 'Check for updates'}
                      </button>
                    </div>
                  </SettingRow>

                  <SettingRow
                    title="Changelog"
                    detail={`Current version: v${packageJson.version}`}
                  >
                    <button
                      type="button"
                      className="settings-secondary settings-about-btn"
                      onClick={() => void openChangelogPage(packageJson.version)}
                    >
                      View changelog
                    </button>
                  </SettingRow>

                  <SettingRow
                    title="Mobile app"
                   
                  >
                    <div className="settings-about-actions">
                      <button
                        type="button"
                        className="settings-secondary settings-about-btn"
                        onClick={() => setActiveTab('environments')}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <rect x="7" y="2" width="10" height="20" rx="2.5" />
                          <path d="M11 18h2" />
                        </svg>
                        Pair phone
                      </button>
                      <button
                        type="button"
                        className="settings-secondary settings-about-btn"
                        onClick={() => void openSitePage('/download')}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M5 16v-2a7 7 0 0 1 14 0v2" />
                          <path d="m8 6-1.5-2.5M16 6l1.5-2.5" />
                          <circle cx="9.5" cy="12" r="0.8" fill="currentColor" stroke="none" />
                          <circle cx="14.5" cy="12" r="0.8" fill="currentColor" stroke="none" />
                          <path d="M4 16h16" />
                        </svg>
                        Android
                      </button>
                    </div>
                  </SettingRow>
                </Section>

                <Section title="Legal">
                  <SettingRow
                    title="Privacy policy"
                    detail="No account, ads or analytics."
                  >
                    <button
                      type="button"
                      className="settings-secondary settings-about-btn"
                      onClick={() => void openSitePage('/privacy')}
                    >
                      View policy
                    </button>
                  </SettingRow>

                  <SettingRow
                    title="Terms of service"
                    detail="Terms for using Spacron."
                  >
                    <button
                      type="button"
                      className="settings-secondary settings-about-btn"
                      onClick={() => void openSitePage('/terms')}
                    >
                      View terms
                    </button>
                  </SettingRow>

                  <SettingRow
                    title="Open source license"
                    detail="MIT License."
                  >
                    <button
                      type="button"
                      className="settings-secondary settings-about-btn"
                      onClick={() => openExternalUrl('https://github.com/Samuel00098/spacron/blob/main/LICENSE')}
                    >
                      View license
                    </button>
                  </SettingRow>
                </Section>

                <Section title="Maintenance">
                  <SettingRow
                    title="Factory reset"
                    detail="Clears Spacron data. Agent accounts and project folders are kept."
                  >
                    <button type="button" className="settings-danger" onClick={resetAllSettings}>Factory Reset</button>
                  </SettingRow>
                </Section>
              </>
            )}
          </main>
        </div>
        {active && <PanelSnow />}
      </div>
    </div>
  );
}
