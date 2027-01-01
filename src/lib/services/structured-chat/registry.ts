import { prepareSessionBrief } from '$lib/stores/terminal';
import { buildAgentCharter, buildProjectBriefMessage } from '$lib/services/orchestrator/agent-charter';
import { noteSideMessage } from '$lib/services/side-chat-context';
import { preferredStructuredModel, rememberStructuredModel } from './model-preference';
import type { StructuredAccess, StructuredChatState } from './codex-session';
import { codexProvider } from './codex-session';
import { claudeProvider } from './claude-session';
import { createAcpProvider } from './acp-session';
import { piProvider } from './pi-session';
import type {
  StructuredChatProvider,
  StructuredProviderCapabilities,
  StructuredSubagentSession,
} from './provider';
import {
  answerMcpSubagent,
  cancelMcpSubagent,
  getParentForChildSession,
  listMcpSubagents,
  openMcpParentSession,
  openMcpSubagentPane,
  spawnMcpSubagent,
  subscribeAllMcpSubagents,
  subscribeMcpSubagents,
  type ParentSessionRef,
} from './mcp-subagents';

// Built on first use, not at import: this module is inside an import cycle with
// the terminal store, so the provider modules may not have finished loading yet.
let providerMap: Map<string, StructuredChatProvider> | null = null;
function providers(): Map<string, StructuredChatProvider> {
  if (!providerMap) {
    providerMap = buildProviders();
    for (const provider of providerMap.values()) configureProvider(provider);
  }
  return providerMap;
}
const buildProviders = () => new Map<string, StructuredChatProvider>([
  [codexProvider.agent, codexProvider],
  [claudeProvider.agent, claudeProvider],
  ...['opencode', 'grok', 'antigravity', 'cursor', 'copilot', 'kimi', 'hermes', 'omp'].map((agent) => [agent, createAcpProvider(agent)] as const),
  [piProvider.agent, piProvider],
]);

export function structuredChatProvider(agent: string | null | undefined): StructuredChatProvider | null {
  if (!agent) return null;
  const map = providers();
  const existing = map.get(agent);
  if (existing) return existing;
  if (!agent.startsWith('acp:')) return null;
  const provider = createAcpProvider(agent);
  registerStructuredChatProvider(provider);
  return provider;
}

export function providerCapabilities(agent: string | null | undefined): StructuredProviderCapabilities | null {
  return structuredChatProvider(agent)?.capabilities ?? null;
}

function configureProvider(provider: StructuredChatProvider): void {
  const start = provider.start.bind(provider);
  const send = provider.send.bind(provider);
  const close = provider.close.bind(provider);
  const setModel = provider.setModel.bind(provider);
  const pendingBriefs = new Map<number, { cwd: string; delivery?: Promise<void> }>();
  provider.start = async (sessionId, cwd, options) => {
    const pending = { cwd };
    if (options?.standaloneBrowser) pendingBriefs.delete(sessionId);
    else pendingBriefs.set(sessionId, pending);
    // The last picked model is only for new conversations: a chat that already
    // has a model, or resumes a conversation, must not take another chat's pick.
    const model = options?.model
      ?? provider.get(sessionId)?.model
      ?? (options?.resumeId ? null : preferredStructuredModel(provider.agent));
    try {
      await start(sessionId, cwd, { ...options, model });
    } catch (error) {
      if (pendingBriefs.get(sessionId) === pending) pendingBriefs.delete(sessionId);
      throw error;
    }
  };
  provider.send = async (sessionId, text, images) => {
    // The brief tells an agent to start working, which a question must not do.
    if (noteSideMessage(sessionId)) return send(sessionId, text, images);
    const pending = pendingBriefs.get(sessionId);
    if (!pending || text === '/compact') return send(sessionId, text, images);
    if (pending.delivery) {
      await pending.delivery;
      if (pendingBriefs.get(sessionId) === pending) {
        return send(sessionId, text, images);
      }
      return;
    }
    pending.delivery = (async () => {
      const goal = text.trim() || 'Review the attached material.';
      const path = await prepareSessionBrief(sessionId, pending.cwd);
      if (pendingBriefs.get(sessionId) !== pending) return;
      await send(sessionId, path ? buildProjectBriefMessage(goal, {}, path) : buildAgentCharter(goal), images);
    })();
    try {
      await pending.delivery;
    } catch (error) {
      pending.delivery = undefined;
      throw error;
    }
  };
  provider.close = (sessionId) => {
    pendingBriefs.delete(sessionId);
    // A closed side or standalone chat gives up its computer-use permission.
    if (sessionId < 0) {
      void import('$lib/stores/mcpBridge')
        .then((bridge) => bridge.releaseChatIdentity(sessionId))
        .catch(() => {});
    }
    return close(sessionId);
  };
  provider.setModel = (sessionId, model) => {
    setModel(sessionId, model);
    rememberStructuredModel(provider.agent, model);
  };
}

export function registerStructuredChatProvider(provider: StructuredChatProvider): void {
  configureProvider(provider);
  providers().set(provider.agent, provider);
}

export function getStructuredChat(agent: string | null | undefined, sessionId: number): StructuredChatState | null {
  return structuredChatProvider(agent)?.get(sessionId) ?? null;
}

export function subscribeStructuredChat(agent: string | null | undefined, listener: () => void): () => void {
  return structuredChatProvider(agent)?.subscribe(listener) ?? (() => {});
}

export async function startStructuredChat(agent: string, sessionId: number, cwd: string, options?: { access?: StructuredAccess; resumeId?: string | null; model?: string | null; effort?: string | null; accountId?: string | null }): Promise<void> {
  const provider = structuredChatProvider(agent);
  if (!provider) throw new Error(`No structured chat provider for ${agent}`);
  await provider.start(sessionId, cwd, options);
}

export async function sendStructuredChat(agent: string, sessionId: number, text: string, images: string[] = []): Promise<void> {
  try {
    const { captureStructuredTurnCheckpoint } = await import('./session-store');
    await captureStructuredTurnCheckpoint(sessionId, text);
  } catch {
    // Checkpointing is best-effort and never blocks sending a prompt.
  }
  await structuredChatProvider(agent)?.send(sessionId, text, images);
}

export async function interruptStructuredChat(agent: string, sessionId: number): Promise<void> {
  await structuredChatProvider(agent)?.interrupt(sessionId);
}

export async function resumeStructuredTurn(agent: string, sessionId: number): Promise<boolean> {
  const provider = structuredChatProvider(agent);
  if (!provider?.resumeTurn) return false;
  await provider.resumeTurn(sessionId);
  return true;
}

export function setStructuredChatModel(agent: string, sessionId: number, model: string): void {
  structuredChatProvider(agent)?.setModel(sessionId, model);
}

export function setStructuredChatEffort(agent: string, sessionId: number, effort: string): void {
  structuredChatProvider(agent)?.setEffort(sessionId, effort);
}

export function setStructuredChatFast(agent: string, sessionId: number, fast: boolean): void {
  structuredChatProvider(agent)?.setFast?.(sessionId, fast);
}

export function setStructuredChatUltracode(agent: string, sessionId: number, on: boolean): void {
  structuredChatProvider(agent)?.setUltracode?.(sessionId, on);
}

export function setStructuredChatAccess(agent: string, sessionId: number, access: StructuredAccess): void {
  structuredChatProvider(agent)?.setAccess(sessionId, access);
}

export async function answerStructuredChatApproval(
  agent: string,
  sessionId: number,
  requestId: string | number,
  decision: 'accept' | 'acceptForSession' | 'decline',
  optionId?: string,
  answers?: import('./ask').AskAnswer[],
): Promise<void> {
  await structuredChatProvider(agent)?.answerApproval(sessionId, requestId, decision, optionId, answers);
}

export async function closeStructuredChat(agent: string, sessionId: number): Promise<void> {
  await structuredChatProvider(agent)?.close(sessionId);
}

export async function rewindStructuredChat(agent: string, sessionId: number, target?: { turnId?: string; checkpointId?: string } | number): Promise<boolean> {
  const provider = structuredChatProvider(agent);
  if (!provider?.rewind) return false;
  return provider.rewind(sessionId, target);
}

export async function forkStructuredChat(agent: string, sessionId: number, newSessionId?: number): Promise<{ nativeSessionId: string | null } | boolean> {
  const provider = structuredChatProvider(agent);
  if (!provider?.fork) return false;
  return provider.fork(sessionId, newSessionId);
}

export async function steerStructuredChat(agent: string, sessionId: number, text: string, images: string[] = []): Promise<void> {
  const provider = structuredChatProvider(agent);
  if (provider?.steer) await provider.steer(sessionId, text, images);
  else await provider?.send(sessionId, text, images);
}

export async function compactStructuredChat(agent: string, sessionId: number, automatic = false): Promise<void> {
  const provider = structuredChatProvider(agent);
  if (provider?.compact) await provider.compact(sessionId, automatic);
  else await provider?.send(sessionId, '/compact');
}

export function getStructuredSubagents(agent: string, sessionId: number): StructuredSubagentSession[] {
  const provider = structuredChatProvider(agent);
  const providerSubs = provider?.subagents?.(sessionId) ?? provider?.get(sessionId)?.subagents ?? [];
  const mcpSubs = listMcpSubagents(sessionId);
  const map = new Map<string, StructuredSubagentSession>();
  // The origin tells the UI whose subagent tree this is: the provider's own
  // (only when its adapter really implements it) or one Spacron spawned.
  // A provider's own child is that same agent, so it always wears its brand,
  // whatever the provider's tool for starting one is called.
  const owner = (provider?.agent ?? agent).replace(/^acp:/, '');
  for (const s of providerSubs) map.set(s.id, { ...s, agent: owner, origin: 'native' });
  for (const s of mcpSubs) map.set(s.id, { ...s, origin: s.origin ?? 'spacron' });
  return Array.from(map.values());
}

export function subscribeStructuredSubagents(sessionId: number, listener: () => void): () => void {
  return subscribeMcpSubagents(sessionId, listener);
}

/** True when this adapter really implements its own subagent tree. */
export function providerOwnsSubagents(agent: string | null | undefined): boolean {
  const provider = structuredChatProvider(agent);
  return Boolean(provider?.spawnSubagent && provider.capabilities?.subagents.spawn);
}

export async function spawnStructuredSubagent(
  agent: string,
  sessionId: number,
  assignment: string,
  options?: { agent?: string; model?: string },
): Promise<StructuredSubagentSession | null> {
  const provider = structuredChatProvider(agent);
  if (providerOwnsSubagents(agent) && provider?.spawnSubagent) {
    try {
      const child = await provider.spawnSubagent(sessionId, assignment, options);
      return { ...child, origin: 'native' };
    } catch (e) {
      console.warn('[structured-chat] Provider spawnSubagent failed, falling back to Spacron MCP:', e);
    }
  }
  // Native Spacron MCP engine: a separate agent session, isolated in a worktree
  // when the parent's record has a project.
  return spawnMcpSubagent(sessionId, assignment, { preset: options?.agent, model: options?.model });
}

export async function answerStructuredSubagent(agent: string, sessionId: number, subagentId: string, answer: string): Promise<void> {
  const provider = structuredChatProvider(agent);
  if (provider?.answerSubagent) {
    try {
      await provider.answerSubagent(sessionId, subagentId, answer);
      return;
    } catch {}
  }
  await answerMcpSubagent(subagentId, answer);
}

export async function cancelStructuredSubagent(agent: string, sessionId: number, subagentId: string): Promise<void> {
  if (listMcpSubagents(sessionId).some((child) => child.id === subagentId)) {
    await cancelMcpSubagent(subagentId);
    return;
  }
  const provider = structuredChatProvider(agent);
  if (provider?.cancelSubagent) {
    try {
      await provider.cancelSubagent(sessionId, subagentId);
      return;
    } catch {}
  }
  await cancelMcpSubagent(subagentId);
}

export function openStructuredSubagent(subagentId: string, event?: { ctrlKey: boolean; metaKey: boolean; button: number }): void {
  openMcpSubagentPane(subagentId, event && (event.ctrlKey || event.metaKey || event.button === 1));
}

export function getStructuredParent(childSessionId: number): ParentSessionRef | null {
  return getParentForChildSession(childSessionId);
}

export function openStructuredParent(childSessionId: number): boolean {
  return openMcpParentSession(childSessionId);
}

export function subscribeAllStructuredSubagents(listener: () => void): () => void {
  return subscribeAllMcpSubagents(listener);
}
