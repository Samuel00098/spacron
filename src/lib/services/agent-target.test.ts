import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import {
  sessions,
  devSessions,
  activeSessionId,
  terminalInputRequest,
  terminalChatInputRequest,
  promptBarImage,
  type TerminalSessionInfo,
} from '$lib/stores/terminal';
import { sendToSharedAgentChat } from './shared-agent-send';
import { setSessionPicks, setTerminalChatView } from '$lib/services/terminal-chat';
import { structuredChatPanes } from '$lib/services/structured-chat/panes';
import {
  getActiveAgentTargets,
  resolveDefaultTarget,
  dataUrlToBytes,
  dispatchPromptToAgent,
  type AgentTarget,
} from './agent-target';

vi.mock('./shared-agent-send', () => ({
  canSendToSharedAgent: (command: string) => ['claude', 'codex'].includes(command),
  sendToSharedAgentChat: vi.fn().mockResolvedValue(-1),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args: any) => {
    if (cmd === 'save_pasted_image') {
      return `C:/Users/test/.spacron/pasted/${args.name}`;
    }
    return null;
  }),
}));

describe('agent-target service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessions.set([]);
    devSessions.set([]);
    activeSessionId.set(null);
    terminalInputRequest.set(null);
    terminalChatInputRequest.set(null);
    promptBarImage.set(null);
    structuredChatPanes.set({});
  });

  describe('dataUrlToBytes', () => {
    it('converts base64 data URL to bytes array', () => {
      const dataUrl = 'data:image/png;base64,aGVsbG8=';
      const bytes = dataUrlToBytes(dataUrl);
      expect(bytes.length).toBe(5);
      expect(String.fromCharCode(...bytes)).toBe('hello');
    });
  });

  describe('getActiveAgentTargets', () => {
    it('returns empty array when no sessions exist', () => {
      expect(getActiveAgentTargets()).toEqual([]);
    });

    it('ignores plain shell sessions without agentPreset', () => {
      sessions.set([
        { id: 1, title: 'bash', isRunning: true, projectId: 'p1' } as TerminalSessionInfo,
      ]);
      expect(getActiveAgentTargets()).toEqual([]);
    });

    it('ignores non-running or hidden agent sessions', () => {
      sessions.set([
        { id: 1, agentPreset: 'claude', isRunning: false, projectId: 'p1' } as TerminalSessionInfo,
        { id: 2, agentPreset: 'codex', isRunning: true, hidden: true, projectId: 'p1' } as TerminalSessionInfo,
      ]);
      expect(getActiveAgentTargets()).toEqual([]);
    });

    it('includes running agent sessions and detects Chat vs Terminal mode', () => {
      sessions.set([
        {
          id: 1,
          agentPreset: 'claude',
          agentName: 'Claude Code',
          isRunning: true,
          projectId: 'p1',
          lastActivatedAt: 100,
        } as TerminalSessionInfo,
        {
          id: 2,
          agentPreset: 'codex',
          agentName: 'Codex',
          isRunning: true,
          projectId: 'p1',
          lastActivatedAt: 200,
        } as TerminalSessionInfo,
      ]);

      setTerminalChatView(1, true);
      setTerminalChatView(2, false);

      const targets = getActiveAgentTargets();
      expect(targets.length).toBe(2);

      const claude = targets.find((t) => t.id === 1)!;
      expect(claude.isChatView).toBe(true);
      expect(claude.displayName).toBe('Claude Code');

      const codex = targets.find((t) => t.id === 2)!;
      expect(codex.isChatView).toBe(false);
      expect(codex.displayName).toBe('Codex');
    });
  });

  describe('resolveDefaultTarget', () => {
    it('returns null for empty target list', () => {
      expect(resolveDefaultTarget([])).toBeNull();
    });

    it('automatically selects the only open agent when length === 1', () => {
      const singleTarget: AgentTarget = {
        id: 42,
        sessionId: 42,
        name: 'Claude Code',
        preset: 'claude',
        displayName: 'Claude Code (Chat)',
        isChatView: true,
        isDev: false,
        lastActivatedAt: 1234,
      };

      const resolved = resolveDefaultTarget([singleTarget]);
      expect(resolved).toBe(singleTarget);
      expect(resolved?.id).toBe(42);
    });

    it('prefers active session if among targets when multiple agents are open', () => {
      const t1: AgentTarget = {
        id: 1,
        sessionId: 1,
        name: 'Claude Code',
        preset: 'claude',
        displayName: 'Claude Code (Chat)',
        isChatView: true,
        isDev: false,
        lastActivatedAt: 100,
      };
      const t2: AgentTarget = {
        id: 2,
        sessionId: 2,
        name: 'Codex',
        preset: 'codex',
        displayName: 'Codex (Terminal)',
        isChatView: false,
        isDev: false,
        lastActivatedAt: 200,
      };

      activeSessionId.set(2);
      expect(resolveDefaultTarget([t1, t2])?.id).toBe(2);

      activeSessionId.set(1);
      expect(resolveDefaultTarget([t1, t2])?.id).toBe(1);
    });
  });

  describe('dispatchPromptToAgent', () => {
    it.each([true, false])('uses shared chat for an agent selected from view %s', async (isChatView) => {
      const sessionId = isChatView ? 10 : 20;
      sessions.set([{ id: sessionId, agentPreset: 'codex', isRunning: true, projectId: 'p1' } as TerminalSessionInfo]);
      setTerminalChatView(sessionId, isChatView);
      setSessionPicks(sessionId, { model: 'picked-model', effort: 'high' });
      const selected = getActiveAgentTargets()[0];

      await dispatchPromptToAgent(selected, 'Fix the header', {
        imageDataUrl: 'data:image/png;base64,aGVsbG8=',
        imageName: 'header.png',
      });

      expect(sendToSharedAgentChat).toHaveBeenCalledWith(expect.objectContaining({
        command: 'codex', projectId: 'p1', model: 'picked-model', effort: 'high',
        text: 'Fix the header', images: ['C:/Users/test/.spacron/pasted/header.png'],
      }));
      expect(get(terminalInputRequest)).toBeNull();
      expect(get(terminalChatInputRequest)).toBeNull();
      expect(get(promptBarImage)).toBeNull();
    });

    it('does not silently redirect when a selected session disappears', async () => {
      sessions.set([{ id: 40, agentPreset: 'codex', isRunning: true, projectId: 'p1' } as TerminalSessionInfo]);
      const selected = getActiveAgentTargets()[0];
      sessions.set([]);
      await expect(dispatchPromptToAgent(selected, 'Fix the header')).rejects.toThrow('no longer available');
      expect(sendToSharedAgentChat).not.toHaveBeenCalled();
    });
  });
});
