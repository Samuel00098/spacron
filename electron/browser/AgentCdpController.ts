import { randomUUID } from 'node:crypto';
import { WebContents } from 'electron';
import { insertHostedText, pressHostedKey, pressKeepingAppFocus, type FrameSessions } from './hostedTabInput';
import { BrowserManager } from './BrowserManager';

interface ConsoleEntry {
  level: 'error' | 'warning' | 'info' | 'debug';
  text: string;
  url?: string;
  timestamp: number;
}

interface NetworkEntry {
  index: number;
  requestId: string;
  url: string;
  method: string;
  resourceType: string;
  status?: number;
  statusText?: string;
  requestHeaders?: Record<string, string>;
  requestBody?: string;
  responseHeaders?: Record<string, string>;
  failed?: string;
}

interface TabCdpState {
  attached: boolean;
  refs: Map<string, number>; // ref ("e1") -> backendDOMNodeId
  lastSnapshotText: string;
  consoleLogs: ConsoleEntry[];
  networkLog: NetworkEntry[];
  networkByReqId: Map<string, NetworkEntry>;
  pendingDialog: { message: string; type: string } | null;
  frameSessions: FrameSessions;
}

const MAX_CONSOLE_ENTRIES = 500;
const MAX_NETWORK_ENTRIES = 300;
const STATIC_RESOURCE_TYPES = new Set(['Image', 'Font', 'Stylesheet', 'Script', 'Media', 'Other']);

const SPECIAL_KEYS: Record<string, { key: string; code: string; windowsVirtualKeyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
};

export interface AgentToolContext {
  agentId: string;
  agentName?: string;
  tabId?: string;
  reuseActiveTab?: boolean;
  /** Run in a hidden offscreen Chromium window (background bot runs). */
  hidden?: boolean;
  /** Isolated Electron session partition (e.g. per-run bot partition). */
  partition?: string;
  /** Open a dedicated new tab instead of reusing the user's active tab. */
  forceNewTab?: boolean;
}

/** Quiet time after a tool call before the agent is taken to be done with the tab. */
/** Longest one field may take to type, letter by letter. */
const TYPE_TOTAL_MS = 4_000;
/** The same for all the fields of one form together. */
const TYPE_FORM_TOTAL_MS = 10_000;

/**
 * How to type `count` letters so it looks like a person: one at a time, faster
 * for longer text, and a few at a time only when it would not fit in `totalMs`.
 */
export function typingPace(count: number, totalMs = TYPE_TOTAL_MS): { perStep: number; stepMs: number } {
  const minStepMs = 12;
  const perStep = Math.max(1, Math.ceil((count * minStepMs) / totalMs));
  const steps = Math.max(1, Math.ceil(count / perStep));
  return { perStep, stepMs: Math.min(14, Math.max(minStepMs, totalMs / steps)) };
}

const AGENT_IDLE_RELEASE_MS = 2 * 60_000;

export class AgentCdpController {
  private browser: BrowserManager;
  private tabStates = new Map<string, TabCdpState>();
  /** Where the agent's pointer last was per tab, so the next move glides from there. */
  private pointerPositions = new Map<string, { x: number; y: number }>();
  private agentTabBindings = new Map<string, string>(); // agentId -> tabId
  /** Agents whose turn was reported over: the pages they used are free for others in the project. */
  private finishedAgents = new Set<string>();
  private callsInFlight = new Map<string, number>(); // agentId -> running tool calls
  private idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Agents whose chat is not on screen, and whether its page can load behind it. */
  private chatPlaces = new Map<string, 'behind' | 'elsewhere'>();
  private defaultReuseActiveTab = true;
  private defaultAgentBrowserAutoShow = true;

  constructor(browser: BrowserManager) {
    this.browser = browser;
  }

  setDefaultReuseActiveTab(reuse: boolean): void {
    this.defaultReuseActiveTab = reuse;
  }

  setDefaultAgentBrowserAutoShow(enabled: boolean): void {
    this.defaultAgentBrowserAutoShow = enabled;
  }

  setAgentChatPlaces(places: unknown): void {
    this.chatPlaces = new Map(
      Object.entries(places && typeof places === 'object' ? places : {})
        .filter((entry): entry is [string, 'behind' | 'elsewhere'] => entry[1] === 'behind' || entry[1] === 'elsewhere'),
    );
  }

  /** The agent's chat is not the one on screen: its pages must not touch what is. */
  private isOffScreen(ctx: AgentToolContext): boolean {
    return this.usesSidebarBrowser(ctx) && this.chatPlaces.has(ctx.agentId || 'default');
  }

  private isNormalProjectAgent(ctx: AgentToolContext): boolean {
    return !ctx.partition && !ctx.forceNewTab;
  }

  /** A No Project chat: its own tabs, shown in the same right-sidebar Browser as a project's. */
  private isChatAgent(ctx: AgentToolContext): boolean {
    return Boolean(ctx.partition?.startsWith('spacron-chat-'));
  }

  private usesSidebarBrowser(ctx: AgentToolContext): boolean {
    return this.isNormalProjectAgent(ctx) || this.isChatAgent(ctx);
  }

  private shouldRunHidden(ctx: AgentToolContext): boolean {
    return Boolean(ctx.hidden) || (this.usesSidebarBrowser(ctx)
      && (!this.defaultAgentBrowserAutoShow || this.chatPlaces.get(ctx.agentId || 'default') === 'elsewhere'));
  }

  pauseTabForUser(tabId: string): void {
    this.browser.setAgentPaused(tabId, true);
  }

  resumeTabForAgent(tabId: string): void {
    this.browser.setAgentPaused(tabId, false);
  }

  private bindTab(agentId: string, tabId: string): void {
    for (const [other, tid] of this.agentTabBindings) {
      if (other !== agentId && tid === tabId && this.finishedAgents.has(other)) this.agentTabBindings.delete(other);
    }
    this.agentTabBindings.set(agentId, tabId);
  }

  /** Another agent that is still at work has this page. */
  private boundToOther(tabId: string, agentId: string): boolean {
    return Array.from(this.agentTabBindings).some(
      ([other, tid]) => other !== agentId && tid === tabId && !this.finishedAgents.has(other),
    );
  }

  /** The agent's turn is over. Its next turn resumes the same tab, unless another agent has taken it by then. */
  endAgentTurn(agentId: string): void {
    this.finishedAgents.add(agentId);
    this.releaseNames(agentId);
  }

  /** Take the agent's name off every visible tab. */
  private releaseNames(agentId: string): void {
    clearTimeout(this.idleTimers.get(agentId));
    this.idleTimers.delete(agentId);
    // Hidden tabs keep their owner: closing the run's tabs looks them up by it.
    for (const tab of this.browser.listTabs({ includeBot: true })) {
      if (tab.ownerAgent?.sessionId === agentId) this.browser.setTabAgentControl(tab.id, null);
    }
  }

  releaseAgent(agentId: string, opts?: { closeHidden?: boolean }): void {
    this.endAgentTurn(agentId);
    const tabId = this.agentTabBindings.get(agentId);
    if (tabId) {
      this.browser.setTabAgentControl(tabId, null);
      this.agentTabBindings.delete(agentId);
    }
    if (opts?.closeHidden) {
      const hiddenTabs = this.browser.listTabs({ hiddenOwnerAgentId: agentId });
      const partitionsToClear = new Set<string>();
      for (const tab of hiddenTabs) {
        if (tab.partition && !tab.partition.startsWith('persist:')) {
          partitionsToClear.add(tab.partition);
        }
        const wc = this.browser.getTabWebContents(tab.id);
        if (wc && !wc.isDestroyed() && wc.debugger.isAttached()) {
          try {
            wc.debugger.detach();
          } catch {
            // ignore
          }
        }
        this.tabStates.delete(tab.id);
        this.browser.closeTab(tab.id);
      }
      if (tabId && this.browser.isTabHidden(tabId)) {
        const partition = this.browser.getTabPartition(tabId);
        if (partition && !partition.startsWith('persist:')) {
          partitionsToClear.add(partition);
        }
        this.tabStates.delete(tabId);
        this.browser.closeTab(tabId);
      }
      for (const partition of partitionsToClear) {
        void this.browser.clearBrowsingData(partition).catch(() => {});
      }
    }
  }

  private getOrCreateState(tabId: string): TabCdpState {
    let state = this.tabStates.get(tabId);
    if (!state) {
      state = {
        attached: false,
        refs: new Map(),
        lastSnapshotText: '',
        consoleLogs: [],
        networkLog: [],
        networkByReqId: new Map(),
        pendingDialog: null,
        frameSessions: new Map(),
      };
      this.tabStates.set(tabId, state);
    }
    return state;
  }

  private static sameDestination(a: string, b: string): boolean {
    const norm = (raw: string) => {
      try {
        const u = new URL(raw);
        u.hash = '';
        return `${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
      } catch {
        return raw.trim().toLowerCase();
      }
    };
    return Boolean(a) && Boolean(b) && norm(a) === norm(b);
  }

  private static sameSite(a: string, b: string): boolean {
    try {
      return new URL(a).origin === new URL(b).origin;
    } catch {
      return false;
    }
  }

  /**
   * An already-open visible tab on `url` that no agent owns and the user hasn't paused.
   * An exact page match wins; otherwise any tab on the same site (origin) is reused.
   */
  private findIdleTabForUrl(
    url: string | undefined,
    agentId: string,
    partition?: string,
    excludeId?: string,
  ): string | null {
    if (!url || url === 'about:blank') return null;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
    let sameSiteId: string | null = null;
    for (const t of this.browser.listTabs(partition ? { partition } : undefined)) {
      if (t.id === excludeId) continue;
      if (partition && t.partition !== partition) continue;
      if (t.agentPaused || this.browser.isAgentPaused(t.id)) continue;
      if (t.ownerAgent && t.ownerAgent.sessionId !== agentId) continue;
      if (this.boundToOther(t.id, agentId)) continue;
      const wc = this.browser.getTabWebContents(t.id);
      if (!wc || wc.isDestroyed() || !this.browser.isHostedTab(t.id, wc)) continue;
      if (AgentCdpController.sameDestination(t.url, url)) return t.id;
      if (!sameSiteId && /^https?:/i.test(url) && AgentCdpController.sameSite(t.url, url)) sameSiteId = t.id;
    }
    return sameSiteId;
  }

  /** The same for a page that is asleep; it is loaded again first. */
  private async wakeTabForUrl(url: string | undefined, agentId: string, partition?: string): Promise<string | null> {
    if (!url || url === 'about:blank') return null;
    const full = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
    const free = this.browser.listSleepingTabs().filter((t) =>
      (partition ? t.partition === partition : !t.partition.startsWith('spacron-')) && !this.boundToOther(t.id, agentId));
    const found = free.find((t) => AgentCdpController.sameDestination(t.url, full))
      ?? free.find((t) => /^https?:/i.test(full) && AgentCdpController.sameSite(t.url, full));
    return found && (await this.browser.wakeTab(found.id)) ? found.id : null;
  }

  /**
   * A page of the project already on this site, so chats share it instead of
   * each loading a copy. An agent out of sight never gets the one on screen.
   */
  private async findProjectTab(url: string | undefined, ctx: AgentToolContext): Promise<string | null> {
    const agentId = ctx.agentId || 'default';
    const onScreen = this.isOffScreen(ctx) ? this.browser.getActiveTabId() ?? undefined : undefined;
    return this.findIdleTabForUrl(url, agentId, ctx.partition, onScreen)
      ?? this.wakeTabForUrl(url, agentId, ctx.partition);
  }

  /** Open a page in the agent's own chat while another one is on screen. */
  private async openOffScreenTab(ctx: AgentToolContext): Promise<string> {
    const agentId = ctx.agentId || 'default';
    const agentName = ctx.agentName || 'Agent';
    // Asked for by id: the user's own tabs may load at the same moment.
    const tabId = `preview-tab-${randomUUID()}`;
    this.browser.requestOpenPreview('about:blank', {
      partition: ctx.partition, newTab: true, agentId, agentName, tabId,
    });
    const attachedId = await this.browser.waitForGuestTab(5000, { tabId });
    const id = attachedId && this.browser.getTabWebContents(attachedId)
      ? attachedId
      : this.browser.createHiddenTab({
        url: 'about:blank',
        partition: 'persist:spacron-browser',
        ownerAgent: { sessionId: agentId, name: agentName },
      }).id;
    this.bindTab(agentId, id);
    this.browser.setTabAgentControl(id, { sessionId: agentId, name: agentName });
    return id;
  }

  private async resolveTabForAgent(
    ctx: AgentToolContext,
    isNavigate = false,
    targetUrl?: string,
  ): Promise<string> {
    const agentId = ctx.agentId || 'default';
    const agentName = ctx.agentName || 'Agent';
    const sidebarAgent = this.usesSidebarBrowser(ctx);
    const hidden = this.shouldRunHidden(ctx);

    if (
      ctx.tabId &&
      this.browser.getTabWebContents(ctx.tabId) &&
      (!ctx.partition || this.browser.getTabPartition(ctx.tabId) === ctx.partition)
    ) {
      this.ensureAgentControl(ctx.tabId);
      this.bindTab(agentId, ctx.tabId);
      this.browser.setTabAgentControl(ctx.tabId, { sessionId: agentId, name: agentName });
      return ctx.tabId;
    }

    const visibleBot = !hidden && ctx.partition?.startsWith('spacron-bot-');
    const bound = this.agentTabBindings.get(agentId);
    if (bound && !hidden && !this.browser.getTabWebContents(bound)) await this.browser.wakeTab(bound);
    if (bound && this.browser.getTabWebContents(bound)) {
      if (sidebarAgent && hidden && !this.browser.isTabHidden(bound)) {
        // User switched to background mode mid-session: release the visible tab and fall through to create a hidden tab.
        this.browser.setTabAgentControl(bound, null);
        this.agentTabBindings.delete(agentId);
      } else if (sidebarAgent && !hidden && isNavigate && this.browser.isTabHidden(bound)) {
        // Only when it moves to another page, so work on the hidden one is not lost.
        // User switched back to visible sidebar mode mid-session: close the hidden tab and open/reuse a visible one.
        this.releaseAgent(agentId, { closeHidden: true });
      } else {
        // Navigating to a site that's already open in another idle tab: switch to that tab instead of
        // re-using (or opening) one more. Stay put if the bound tab is already on that site.
        const boundUrl = this.browser.listTabs({ includeHidden: true, includeBot: true }).find((t) => t.id === bound)?.url ?? '';
        const wantsOther =
          isNavigate && targetUrl && (!ctx.forceNewTab || visibleBot) && !this.isOffScreen(ctx) && !this.browser.isTabHidden(bound) &&
          !AgentCdpController.sameSite(boundUrl, /^[a-z][a-z0-9+.-]*:/i.test(targetUrl) ? targetUrl : `https://${targetUrl}`);
        const otherId = wantsOther ? this.findIdleTabForUrl(targetUrl, agentId, ctx.partition, bound) : null;
        if (otherId) {
          this.browser.setTabAgentControl(bound, null);
          this.bindTab(agentId, otherId);
          this.browser.setTabAgentControl(otherId, { sessionId: agentId, name: agentName });
          if (!visibleBot) this.browser.selectTab(otherId);
          this.browser.requestRevealPreview({ agentId, agentName, snapToSidebar: true, tabId: otherId });
          return otherId;
        }
        this.ensureAgentControl(bound);
        this.browser.setTabAgentControl(bound, { sessionId: agentId, name: agentName });
        if (!hidden && sidebarAgent && isNavigate) {
          this.browser.requestRevealPreview({ agentId, agentName, snapToSidebar: true, tabId: bound });
        }
        return bound;
      }
    }

    if (hidden) {
      const tab = this.browser.createHiddenTab({
        url: 'about:blank',
        partition: sidebarAgent ? 'persist:spacron-browser' : ctx.partition,
        ownerAgent: { sessionId: agentId, name: agentName },
      });
      this.bindTab(agentId, tab.id);
      return tab.id;
    }

    if (this.isOffScreen(ctx)) {
      const sharedId = await this.findProjectTab(targetUrl, ctx);
      if (!sharedId) return this.openOffScreenTab(ctx);
      this.bindTab(agentId, sharedId);
      this.browser.setTabAgentControl(sharedId, { sessionId: agentId, name: agentName });
      this.browser.requestRevealPreview({ agentId, agentName, tabId: sharedId });
      return sharedId;
    }

    if (visibleBot && targetUrl) {
      const id = this.findIdleTabForUrl(targetUrl, agentId, ctx.partition);
      if (id) {
        this.bindTab(agentId, id);
        this.browser.setTabAgentControl(id, { sessionId: agentId, name: agentName });
        this.browser.requestRevealPreview({ agentId, agentName, tabId: id });
        return id;
      }
    }

    if (ctx.forceNewTab) {
      const existingIds = new Set(this.browser.listTabs({ includeBot: true }).map((t) => t.id));
      // Mount the `<webview>` on `about:blank` first so `dom-ready` fires locally in ~30ms
      // (avoiding a network timeout race on `waitForGuestTab` and preventing double-navigation
      // when `toolNavigate` immediately drives the attached tab to `initialUrl`).
      this.browser.requestOpenPreview('about:blank', {
        partition: ctx.partition,
        newTab: true,
        agentId, agentName,
        snapToSidebar: sidebarAgent,
      });
      const attachedId = await this.browser.waitForGuestTab(5000, {
        excludeIds: existingIds,
        partition: ctx.partition,
      });
      if (attachedId && this.browser.getTabWebContents(attachedId)) {
        this.bindTab(agentId, attachedId);
        this.browser.setTabAgentControl(attachedId, { sessionId: agentId, name: agentName });
        return attachedId;
      }
      const tab = this.browser.createTab({
        url: 'about:blank',
        partition: ctx.partition,
        activate: false,
        ownerAgent: { sessionId: agentId, name: agentName },
      });
      this.bindTab(agentId, tab.id);
      this.browser.setTabAgentControl(tab.id, { sessionId: agentId, name: agentName });
      return tab.id;
    }

    // The page is already open and nobody is using it: take over that tab instead of opening another.
    const idleId = await this.findProjectTab(targetUrl, ctx);
    if (idleId) {
      this.bindTab(agentId, idleId);
      this.browser.setTabAgentControl(idleId, { sessionId: agentId, name: agentName });
      this.browser.selectTab(idleId);
      this.browser.requestRevealPreview({ agentId, agentName, snapToSidebar: true, tabId: idleId });
      return idleId;
    }

    // Check whether another agent already owns the active tab.
    const activeId = this.browser.getActiveTabId();
    const activeOwnedByOther =
      activeId != null && this.boundToOther(activeId, agentId);

    const reuse = ctx.reuseActiveTab ?? this.defaultReuseActiveTab;
    const activeContents = activeId ? this.browser.getTabWebContents(activeId) : null;
    if (reuse && activeId && activeContents && !activeOwnedByOther && !this.browser.isAgentPaused(activeId)
      && this.browser.isHostedTab(activeId, activeContents)) {
      this.bindTab(agentId, activeId);
      this.browser.setTabAgentControl(activeId, { sessionId: agentId, name: agentName });
      this.browser.requestRevealPreview({ agentId, agentName, snapToSidebar: true, tabId: activeId });
      return activeId;
    }

    // If no DOM `<webview>` tab is mounted yet (or another agent owns the active tab),
    // ask the shell UI to open the Browser panel in the right sidebar / a new tab so the user can watch live.
    const existingIds = new Set(this.browser.listTabs().map((t) => t.id));
    if (existingIds.size === 0) {
      this.browser.requestOpenPreview('about:blank', { agentId, agentName, snapToSidebar: true });
      const attachedId = await this.browser.waitForGuestTab(4000, { projectOnly: true });
      if (attachedId && this.browser.getTabWebContents(attachedId)) {
        this.bindTab(agentId, attachedId);
        this.browser.setTabAgentControl(attachedId, { sessionId: agentId, name: agentName });
        return attachedId;
      }
    } else {
      this.browser.requestOpenPreview('about:blank', {
        newTab: true,
        agentId, agentName,
        snapToSidebar: true,
      });
      const attachedId = await this.browser.waitForGuestTab(4000, { excludeIds: existingIds, projectOnly: true });
      if (attachedId && this.browser.getTabWebContents(attachedId)) {
        this.bindTab(agentId, attachedId);
        this.browser.setTabAgentControl(attachedId, { sessionId: agentId, name: agentName });
        return attachedId;
      }
    }

    // Fallback: create a managed WebContentsView tab if the Browser panel UI is not mounted.
    const tab = this.browser.createTab({
      url: 'about:blank',
      activate: !activeOwnedByOther,
      ownerAgent: { sessionId: agentId, name: agentName },
    });
    this.bindTab(agentId, tab.id);
    this.browser.setTabAgentControl(tab.id, { sessionId: agentId, name: agentName });
    return tab.id;
  }

  private async ensureDebugger(tabId: string): Promise<{ wc: WebContents; state: TabCdpState }> {
    const wc = this.browser.getTabWebContents(tabId);
    if (!wc || wc.isDestroyed()) {
      throw new Error(`Browser tab '${tabId}' is no longer open`);
    }
    const state = this.getOrCreateState(tabId);

    if (!wc.debugger.isAttached()) {
      try {
        wc.debugger.attach('1.3');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('Already attached')) {
          throw new Error(`Failed to attach CDP debugger: ${msg}`);
        }
      }
      state.attached = false;
    }

    if (!state.attached) {
      state.attached = true;
      state.frameSessions.clear();
      wc.debugger.removeAllListeners('message');
      wc.debugger.removeAllListeners('detach');

      wc.debugger.on('detach', () => {
        state.attached = false;
      });

      const autoAttachFrames = (sessionId?: string) => wc.debugger.sendCommand('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
        filter: [{ type: 'iframe' }],
      }, sessionId);

      wc.debugger.on('message', (_event, method, params, sessionId) => {
        if (method === 'Target.attachedToTarget') {
          state.frameSessions.set(params.targetInfo.targetId, params.sessionId);
          // Embedded frames can embed further ones.
          void autoAttachFrames(params.sessionId).catch(() => {});
          return;
        }
        if (method === 'Target.detachedFromTarget') {
          for (const [frameId, session] of state.frameSessions) {
            if (session === params.sessionId) state.frameSessions.delete(frameId);
          }
          return;
        }
        if (sessionId) return;
        this.onCdpEvent(state, method, params as Record<string, unknown>);
      });

      await Promise.allSettled([
        wc.debugger.sendCommand('Page.enable'),
        wc.debugger.sendCommand('DOM.enable'),
        wc.debugger.sendCommand('Runtime.enable'),
        wc.debugger.sendCommand('Network.enable'),
        wc.debugger.sendCommand('Accessibility.enable'),
        wc.debugger.sendCommand('Log.enable'),
        // Keep the page believing it is focused. This does not decide where key
        // and text input lands; see hostedTabInput.ts for that.
        wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }),
        autoAttachFrames(),
      ]);
    }

    return { wc, state };
  }

  private onCdpEvent(state: TabCdpState, method: string, params: Record<string, unknown>): void {
    if (method === 'Runtime.consoleAPICalled') {
      const type = String(params.type || 'log');
      const level: ConsoleEntry['level'] =
        type === 'error' || type === 'assert'
          ? 'error'
          : type === 'warning'
            ? 'warning'
            : type === 'debug' || type === 'trace'
              ? 'debug'
              : 'info';
      const args = Array.isArray(params.args) ? params.args : [];
      const text = args
        .map((a: Record<string, unknown>) =>
          a.value !== undefined ? String(a.value) : String(a.description ?? a.type ?? ''),
        )
        .join(' ');
      state.consoleLogs.push({ level, text, timestamp: Date.now() });
      if (state.consoleLogs.length > MAX_CONSOLE_ENTRIES) state.consoleLogs.shift();
    } else if (method === 'Log.entryAdded') {
      const entry = (params.entry || {}) as Record<string, unknown>;
      const rawLevel = String(entry.level || 'info');
      const level: ConsoleEntry['level'] =
        rawLevel === 'error' ? 'error' : rawLevel === 'warning' ? 'warning' : 'info';
      state.consoleLogs.push({
        level,
        text: String(entry.text || ''),
        url: typeof entry.url === 'string' ? entry.url : undefined,
        timestamp: Date.now(),
      });
      if (state.consoleLogs.length > MAX_CONSOLE_ENTRIES) state.consoleLogs.shift();
    } else if (method === 'Page.frameNavigated') {
      const frame = (params.frame || {}) as Record<string, unknown>;
      if (!frame.parentId) {
        state.refs.clear();
      }
    } else if (method === 'Page.javascriptDialogOpening') {
      state.pendingDialog = {
        message: String(params.message || ''),
        type: String(params.type || 'alert'),
      };
    } else if (method === 'Page.javascriptDialogClosed') {
      state.pendingDialog = null;
    } else if (method === 'Network.requestWillBeSent') {
      const reqId = String(params.requestId || '');
      const req = (params.request || {}) as Record<string, unknown>;
      const entry: NetworkEntry = {
        index: state.networkLog.length + 1,
        requestId: reqId,
        url: String(req.url || ''),
        method: String(req.method || 'GET'),
        resourceType: String(params.type || 'Other'),
        requestHeaders: (req.headers || {}) as Record<string, string>,
        requestBody: typeof req.postData === 'string' ? req.postData : undefined,
      };
      state.networkLog.push(entry);
      state.networkByReqId.set(reqId, entry);
      if (state.networkLog.length > MAX_NETWORK_ENTRIES) {
        const dropped = state.networkLog.shift();
        if (dropped) state.networkByReqId.delete(dropped.requestId);
      }
    } else if (method === 'Network.responseReceived') {
      const reqId = String(params.requestId || '');
      const resp = (params.response || {}) as Record<string, unknown>;
      const entry = state.networkByReqId.get(reqId);
      if (entry) {
        entry.status = typeof resp.status === 'number' ? resp.status : undefined;
        entry.statusText = typeof resp.statusText === 'string' ? resp.statusText : undefined;
        entry.responseHeaders = (resp.headers || {}) as Record<string, string>;
      }
    } else if (method === 'Network.loadingFailed') {
      const reqId = String(params.requestId || '');
      const entry = state.networkByReqId.get(reqId);
      if (entry) {
        entry.failed = String(params.errorText || 'Failed');
      }
    }
  }

  /**
   * Dispatch a Playwright-compatible `browser_*` tool call directly against
   * Spacron's in-app Chromium `WebContentsView` via in-process CDP.
   */
  /** Runs one tool call; an agent that then stays quiet gives the tab back even if nothing reported its turn over. */
  async callTool(tool: string, args: Record<string, unknown>, ctx: AgentToolContext): ReturnType<AgentCdpController['runTool']> {
    const agentId = ctx.agentId || 'default';
    clearTimeout(this.idleTimers.get(agentId));
    this.finishedAgents.delete(agentId);
    this.callsInFlight.set(agentId, (this.callsInFlight.get(agentId) ?? 0) + 1);
    try {
      return await this.runTool(tool, args, ctx);
    } finally {
      const left = (this.callsInFlight.get(agentId) ?? 1) - 1;
      if (left > 0) {
        this.callsInFlight.set(agentId, left);
      } else {
        this.callsInFlight.delete(agentId);
        clearTimeout(this.idleTimers.get(agentId));
        this.idleTimers.set(agentId, setTimeout(() => this.releaseNames(agentId), AGENT_IDLE_RELEASE_MS));
      }
    }
  }

  private async runTool(
    tool: string,
    args: Record<string, unknown>,
    ctx: AgentToolContext,
  ): Promise<{ content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError?: boolean }> {
    // Hard security block: never allow arbitrary host/Playwright code execution.
    if (tool === 'browser_run_code_unsafe') {
      return {
        isError: true,
        content: [{ type: 'text', text: 'browser_run_code_unsafe is disabled for security.' }],
      };
    }

    let tabId: string | undefined;
    try {
      if (tool === 'browser_tabs') {
        return await this.toolTabs(args, ctx);
      }
      if (tool === 'browser_close') {
        const agentId = ctx.agentId || 'default';
        const boundId = this.agentTabBindings.get(agentId);
        this.releaseAgent(agentId, {
          closeHidden:
            this.shouldRunHidden(ctx) || Boolean(boundId && this.browser.isTabHidden(boundId)),
        });
        return { content: [{ type: 'text', text: 'Released browser tab.' }] };
      }

      if (tool === 'browser_take_screenshot' && args.scope === 'preview') {
        if (!this.isNormalProjectAgent(ctx) || ctx.hidden) {
          throw new Error('Project Preview screenshots are only available to project agents.');
        }
        const previewId = this.isOffScreen(ctx)
          ? this.agentTabBindings.get(ctx.agentId || 'default')
          : this.browser.getActiveTabId();
        const contents = previewId && this.browser.getTabWebContents(previewId);
        if (!previewId || !contents || !this.browser.isHostedTab(previewId, contents)) {
          throw new Error('Open a page in the project Preview before taking a screenshot.');
        }
        this.ensureAgentControl(previewId);
        return await this.toolScreenshot(previewId, args);
      }

      const isNavigate = tool === 'browser_navigate' || tool === 'browser_navigate_back';
      tabId = await this.resolveTabForAgent(
        ctx,
        isNavigate,
        tool === 'browser_navigate' && typeof args.url === 'string' ? args.url.trim() : undefined,
      );
      if (tool === 'browser_wait_for' || tool === 'browser_navigate_back') {
        this.browser.reportAgentActivity(tabId, 'waiting');
      }
      switch (tool) {
        case 'browser_navigate':
          return await this.toolNavigate(tabId, args);
        case 'browser_navigate_back':
          return await this.toolNavigateBack(tabId);
        case 'browser_snapshot':
          return await this.toolSnapshot(tabId, args);
        case 'browser_find':
          return await this.toolFind(tabId, args);
        case 'browser_take_screenshot':
          return await this.toolScreenshot(tabId, args);
        case 'browser_click':
          return await this.toolClick(tabId, args);
        case 'browser_hover':
          return await this.toolHover(tabId, args);
        case 'browser_type':
          return await this.toolType(tabId, args);
        case 'browser_fill_form':
          return await this.toolFillForm(tabId, args);
        case 'browser_select_option':
          return await this.toolSelectOption(tabId, args);
        case 'browser_press_key':
          return await this.toolPressKey(tabId, args);
        case 'browser_drag':
          return await this.toolDrag(tabId, args);
        case 'browser_handle_dialog':
          return await this.toolHandleDialog(tabId, args);
        case 'browser_wait_for':
          return await this.toolWaitFor(tabId, args);
        case 'browser_resize':
          return await this.toolResize(tabId, args);
        case 'browser_evaluate':
          return await this.toolEvaluate(tabId, args);
        case 'browser_console_messages':
          return await this.toolConsoleMessages(tabId, args);
        case 'browser_network_requests':
          return await this.toolNetworkRequests(tabId, args);
        case 'browser_network_request':
          return await this.toolNetworkRequest(tabId, args);
        default:
          return {
            isError: true,
            content: [{ type: 'text', text: `Unsupported browser tool: ${tool}` }],
          };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [{ type: 'text', text: msg }],
      };
    } finally {
      if (tabId) this.browser.reportAgentActivity(tabId, 'thinking');
    }
  }

  private async toolTabs(args: Record<string, unknown>, ctx: AgentToolContext) {
    const action = String(args.action || 'list');
    const agentId = ctx.agentId || 'default';
    const agentName = ctx.agentName || 'Agent';
    const sidebarAgent = this.usesSidebarBrowser(ctx);
    const hidden = this.shouldRunHidden(ctx);

    if (hidden) {
      const tabs = this.browser.listTabs({ hiddenOwnerAgentId: agentId });
      const current = this.agentTabBindings.get(agentId) ?? null;
      if (action === 'list') {
        const lines = tabs.map(
          (t, idx) =>
            `${idx}: ${t.id === current ? '(current) ' : ''}[${t.title || 'Untitled'}](${t.url})`,
        );
        return {
          content: [{ type: 'text', text: lines.length ? lines.join('\n') : 'No open browser tabs.' }],
        };
      }
      if (action === 'new') {
        const url = typeof args.url === 'string' ? args.url : 'about:blank';
        const sameSiteTab = /^https?:/i.test(url)
          ? tabs.find((t) => AgentCdpController.sameSite(t.url, url))
          : undefined;
        if (sameSiteTab) {
          this.bindTab(agentId, sameSiteTab.id);
          if (!AgentCdpController.sameDestination(sameSiteTab.url, url)) {
            await this.browser.navigate(sameSiteTab.id, url).catch(() => {});
          }
          return { content: [{ type: 'text', text: `Reused already-open tab ${sameSiteTab.id} at ${url}` }] };
        }
        const tab = this.browser.createHiddenTab({
          url,
          partition: sidebarAgent ? 'persist:spacron-browser' : ctx.partition,
          ownerAgent: { sessionId: agentId, name: agentName },
        });
        this.bindTab(agentId, tab.id);
        return { content: [{ type: 'text', text: `Opened tab ${tab.id} at ${tab.url}` }] };
      }
      if (action === 'select') {
        const index = Number(args.index ?? 0);
        const target = tabs[index];
        if (!target) throw new Error(`Tab index ${index} out of range`);
        this.bindTab(agentId, target.id);
        return { content: [{ type: 'text', text: `Selected tab ${index}: ${target.url}` }] };
      }
      if (action === 'close') {
        const target =
          typeof args.index === 'number'
            ? tabs[args.index]
            : tabs.find((t) => t.id === current);
        if (!target) throw new Error('No tab to close');
        this.browser.closeTab(target.id);
        this.tabStates.delete(target.id);
        if (this.agentTabBindings.get(agentId) === target.id) {
          this.agentTabBindings.delete(agentId);
        }
        return { content: [{ type: 'text', text: `Closed tab ${target.id}` }] };
      }
      throw new Error(`Unknown browser_tabs action: ${action}`);
    }

    const isolated = Boolean(ctx.forceNewTab && ctx.partition);
    const offScreen = this.isOffScreen(ctx);
    const allTabs = this.browser.listTabs({ includeBot: true });
    const tabs = [
      ...(isolated ? this.browser.listTabs({ partition: ctx.partition }) : this.browser.listTabs()),
      ...this.browser.listSleepingTabs().filter((t) => !isolated || t.partition === ctx.partition),
    ];
    const bound = this.agentTabBindings.get(agentId) ?? null;

    if (action === 'list') {
      const current = isolated || offScreen ? bound : this.browser.getActiveTabId();
      const lines = tabs.map(
        (t, idx) =>
          `${idx}: ${t.id === current ? '(current) ' : ''}[${t.title || 'Untitled'}](${t.url})${t.ownerAgent ? ` [${t.ownerAgent.name}]` : ''}`,
      );
      return {
        content: [{ type: 'text', text: lines.length ? lines.join('\n') : 'No open browser tabs.' }],
      };
    }
    if (action === 'new') {
      const url = typeof args.url === 'string' ? args.url : 'about:blank';
      const idleId = isolated
        ? (/^https?:/i.test(url) ? tabs.find((t) => AgentCdpController.sameSite(t.url, url))?.id ?? null : null)
        : await this.findProjectTab(url, ctx);
      if (idleId && (await this.browser.wakeTab(idleId))) {
        // Waking and navigating both yield to the UI, where the user can pause control.
        this.ensureAgentControl(idleId);
        const idleUrl = tabs.find((t) => t.id === idleId)?.url ?? '';
        if (!AgentCdpController.sameDestination(idleUrl, url)) {
          await this.browser.navigate(idleId, url).catch(() => {});
          this.ensureAgentControl(idleId);
        }
        if (!offScreen) this.browser.selectTab(idleId);
        this.browser.requestRevealPreview({ agentId, agentName, snapToSidebar: true, tabId: idleId });
        this.bindTab(agentId, idleId);
        this.browser.setTabAgentControl(idleId, { sessionId: agentId, name: agentName });
        return { content: [{ type: 'text', text: `Reused already-open tab ${idleId} at ${url}` }] };
      }
      if (offScreen) {
        const id = await this.openOffScreenTab(ctx);
        if (url !== 'about:blank') await this.browser.navigate(id, url).catch(() => {});
        return { content: [{ type: 'text', text: `Opened tab ${id} at ${url}` }] };
      }
      const existingIds = new Set(allTabs.map((t) => t.id));
      let attachedId: string | null = null;
      if (isolated) {
        if (tabs.length === 0 || sidebarAgent) {
          this.browser.requestOpenPreview('about:blank', {
            partition: ctx.partition,
            newTab: true,
            agentId, agentName,
            snapToSidebar: sidebarAgent,
          });
        } else {
          this.browser.requestNewTab('about:blank', {
            partition: ctx.partition,
            agentName,
          });
        }
        attachedId = await this.browser.waitForGuestTab(5000, {
          excludeIds: existingIds,
          partition: ctx.partition,
        });
      } else {
        this.browser.requestOpenPreview('about:blank', {
          newTab: existingIds.size > 0,
          agentId, agentName,
          snapToSidebar: true,
        });
        attachedId = await this.browser.waitForGuestTab(4000, {
          excludeIds: existingIds,
          projectOnly: true,
        });
      }
      if (attachedId && this.browser.getTabWebContents(attachedId)) {
        this.bindTab(agentId, attachedId);
        this.browser.setTabAgentControl(attachedId, {
          sessionId: agentId,
          name: agentName,
        });
        if (url && url !== 'about:blank') {
          const currentUrl = this.browser.getTabWebContents(attachedId)?.getURL() || '';
          if (!currentUrl || currentUrl === 'about:blank') {
            await this.browser.navigate(attachedId, url).catch(() => {});
          }
        }
        return { content: [{ type: 'text', text: `Opened tab ${attachedId} at ${url}` }] };
      }
      const tab = this.browser.createTab({
        url,
        partition: ctx.partition,
        activate: !isolated,
        ownerAgent: { sessionId: agentId, name: agentName },
      });
      this.bindTab(agentId, tab.id);
      return { content: [{ type: 'text', text: `Opened tab ${tab.id} at ${tab.url}` }] };
    }
    if (action === 'select') {
      const index = Number(args.index ?? 0);
      const target = tabs[index];
      if (!target) throw new Error(`Tab index ${index} out of range`);
      if (!(await this.browser.wakeTab(target.id))) throw new Error(`Tab ${index} could not be loaded again`);
      this.ensureAgentControl(target.id);
      if (sidebarAgent) {
        if (!offScreen) this.browser.selectTab(target.id);
        this.browser.requestRevealPreview({ agentId, agentName, snapToSidebar: true, tabId: target.id });
      }
      this.bindTab(agentId, target.id);
      this.browser.setTabAgentControl(target.id, { sessionId: agentId, name: agentName });
      return { content: [{ type: 'text', text: `Selected tab ${index}: ${target.url}` }] };
    }
    if (action === 'close') {
      const target =
        typeof args.index === 'number'
          ? tabs[args.index]
          : isolated || offScreen
            ? tabs.find((t) => t.id === bound)
            : tabs.find((t) => t.id === this.browser.getActiveTabId());
      if (!target) throw new Error('No tab to close');
      this.ensureAgentControl(target.id);
      this.browser.closeTab(target.id, true);
      this.tabStates.delete(target.id);
      if (this.agentTabBindings.get(agentId) === target.id) {
        this.agentTabBindings.delete(agentId);
      }
      return { content: [{ type: 'text', text: `Closed tab ${target.id}` }] };
    }
    throw new Error(`Unknown browser_tabs action: ${action}`);
  }

  private async toolNavigate(tabId: string, args: Record<string, unknown>) {
    const url = String(args.url || '').trim();
    if (!url) throw new Error('url is required');
    const { wc, state } = await this.ensureDebugger(tabId);
    state.consoleLogs = [];
    state.networkLog = [];
    state.networkByReqId.clear();
    state.refs.clear();

    if (this.browser.isHostedTab(tabId, wc)) {
      let text = 'Open page';
      try {
        const destination = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`);
        if (destination.protocol === 'http:' || destination.protocol === 'https:') {
          text = destination.searchParams.get('q') || `${destination.host}${destination.pathname}`;
        }
      } catch {
        // Keep the navigation tool's normal error handling.
      }
      text = text.slice(0, 120);
      const duration = Math.max(160, Math.min(350, Array.from(text).length * 10));
      await this.pauseForVisibleAction(tabId, 40);
      this.browser.reportAgentActivity(tabId, 'typing');
      this.browser.reportAgentNavigation(tabId, text, duration);
      await this.pauseForVisibleAction(tabId, duration + 40);
    }

    this.browser.reportAgentActivity(tabId, 'waiting');
    const info = await this.browser.navigate(tabId, url);
    await new Promise((r) => setTimeout(r, 250));
    const snap = await this.buildSnapshot(tabId, { maxNodes: 250 });
    return {
      content: [
        {
          type: 'text',
          text: `Navigated to ${info.url}\nTitle: ${info.title}\n\n${snap}`,
        },
      ],
    };
  }

  private async toolNavigateBack(tabId: string) {
    const ok = this.browser.goBack(tabId);
    await new Promise((r) => setTimeout(r, 250));
    const snap = await this.buildSnapshot(tabId, { maxNodes: 250 });
    return {
      content: [{ type: 'text', text: `${ok ? 'Navigated back.' : 'No previous history entry.'}\n\n${snap}` }],
    };
  }

  private async buildSnapshot(
    tabId: string,
    opts?: { depth?: number; maxNodes?: number },
  ): Promise<string> {
    const { wc, state } = await this.ensureDebugger(tabId);
    const res = (await wc.debugger.sendCommand('Accessibility.getFullAXTree', {
      depth: opts?.depth,
    })) as { nodes?: Array<Record<string, unknown>> };

    const nodes = res.nodes || [];
    const byId = new Map<string, Record<string, unknown>>();
    for (const n of nodes) {
      if (typeof n.nodeId === 'string') byId.set(n.nodeId, n);
    }

    state.refs.clear();
    let refSeq = 1;
    const lines: string[] = [];
    const maxNodes = opts?.maxNodes ?? 600;

    const visit = (nodeId: string, indent: number) => {
      if (lines.length >= maxNodes) return;
      const node = byId.get(nodeId);
      if (!node) return;
      const ignored = Boolean(node.ignored);
      const role = String((node.role as Record<string, unknown> | undefined)?.value ?? '');
      const name = String((node.name as Record<string, unknown> | undefined)?.value ?? '').trim();
      const val = (node.value as Record<string, unknown> | undefined)?.value;
      const backendNodeId = typeof node.backendDOMNodeId === 'number' ? node.backendDOMNodeId : null;

      const skipRole =
        ignored ||
        role === 'none' ||
        role === 'generic' ||
        role === 'InlineTextBox' ||
        role === 'LayoutTableCell';

      let nextIndent = indent;
      if (!skipRole && (name || role !== 'StaticText')) {
        let refTag = '';
        if (backendNodeId != null) {
          const ref = `e${refSeq++}`;
          state.refs.set(ref, backendNodeId);
          refTag = ` [ref=${ref}]`;
        }
        const namePart = name ? ` ${JSON.stringify(name.slice(0, 140))}` : '';
        const valPart = val !== undefined && String(val) !== name ? ` value=${JSON.stringify(String(val).slice(0, 80))}` : '';
        lines.push(`${'  '.repeat(Math.min(indent, 12))}- ${role}${namePart}${valPart}${refTag}`);
        nextIndent = indent + 1;
      }

      const children = Array.isArray(node.childIds) ? (node.childIds as string[]) : [];
      for (const cid of children) {
        visit(cid, nextIndent);
      }
    };

    if (nodes.length > 0 && typeof nodes[0].nodeId === 'string') {
      visit(nodes[0].nodeId, 0);
    }

    const header = `Page URL: ${wc.getURL()}\nPage Title: ${wc.getTitle()}`;
    const body = lines.join('\n');
    const full = `${header}\n${body}`;
    state.lastSnapshotText = full;
    return full;
  }

  private async toolSnapshot(tabId: string, args: Record<string, unknown>) {
    const depth = typeof args.depth === 'number' ? args.depth : undefined;
    const text = await this.buildSnapshot(tabId, { depth });
    return { content: [{ type: 'text', text }] };
  }

  private async toolFind(tabId: string, args: Record<string, unknown>) {
    const text = await this.buildSnapshot(tabId);
    const lines = text.split('\n');
    let matcher: (line: string) => boolean;
    if (typeof args.regex === 'string' && args.regex) {
      const m = /^\/(.*)\/([a-z]*)$/.exec(args.regex);
      const re = m ? new RegExp(m[1], m[2]) : new RegExp(args.regex);
      matcher = (l) => re.test(l);
    } else {
      const needle = String(args.text || '').toLowerCase();
      matcher = (l) => l.toLowerCase().includes(needle);
    }

    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (matcher(lines[i])) {
        const start = Math.max(0, i - 1);
        const end = Math.min(lines.length - 1, i + 1);
        for (let j = start; j <= end; j++) {
          out.push(`${j + 1}: ${lines[j]}`);
        }
        out.push('---');
        if (out.length > 120) break;
      }
    }
    return {
      content: [{ type: 'text', text: out.length ? out.join('\n') : 'No matching elements found.' }],
    };
  }

  private async showTargetScroll(tabId: string, wc: WebContents, target: { selector: string } | { objectId: string }) {
    if (!this.browser.isHostedTab(tabId, wc)) return;
    const scroll = `function(selector) {
      const element = selector ? document.querySelector(selector) : this;
      if (!element?.getBoundingClientRect) return false;
      const rect = element.getBoundingClientRect();
      const view = element.ownerDocument.defaultView;
      if (view.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
      const hit = element.getRootNode().elementFromPoint?.(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (hit && element.contains(hit)) return false;
      element.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      return true;
    }`;
    const result = await ('objectId' in target
      ? wc.debugger.sendCommand('Runtime.callFunctionOn', {
        objectId: target.objectId,
        functionDeclaration: scroll,
        returnByValue: true,
      })
      : wc.debugger.sendCommand('Runtime.evaluate', {
        expression: `(${scroll})(${JSON.stringify(target.selector)})`,
        returnByValue: true,
      })
    ).catch(() => null) as { result?: { value?: boolean } } | null;
    if (result?.result?.value === true) {
      this.browser.reportAgentActivity(tabId, 'scrolling');
      await this.pauseForVisibleAction(tabId, 160);
    }
  }

  private async resolveTargetPoint(
    tabId: string,
    wc: WebContents,
    state: TabCdpState,
    target: string,
  ): Promise<{ x: number; y: number; backendNodeId?: number; objectId?: string }> {
    const cleanRef = target.replace(/^\[?ref=/, '').replace(/\]$/, '').trim();
    const backendNodeId = state.refs.get(cleanRef);

    if (backendNodeId != null) {
      const resolved = (await wc.debugger
        .sendCommand('DOM.resolveNode', { backendNodeId })
        .catch(() => null)) as { object?: { objectId?: string } } | null;
      const objectId = resolved?.object?.objectId;
      if (objectId) await this.showTargetScroll(tabId, wc, { objectId });
      await wc.debugger
        .sendCommand('DOM.scrollIntoViewIfNeeded', { backendNodeId })
        .catch(() => {});
      const box = (await wc.debugger.sendCommand('DOM.getBoxModel', {
        backendNodeId,
      })) as { model?: { content?: number[] } };
      const quad = box.model?.content;
      if (quad && quad.length >= 8) {
        const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
        const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
        return { x, y, backendNodeId, objectId };
      }
    }

    // Fallback: treat target as a CSS selector
    await this.showTargetScroll(tabId, wc, { selector: target });
    const evalRes = (await wc.debugger.sendCommand('Runtime.evaluate', {
      expression: `(() => {
        const el = document.querySelector(${JSON.stringify(target)});
        if (!el) return null;
        const before = el.getBoundingClientRect();
        const hit = document.elementFromPoint(before.left + before.width / 2, before.top + before.height / 2);
        if (!hit || !el.contains(hit)) el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`,
      returnByValue: true,
    })) as { result?: { value?: { x: number; y: number } | null } };

    const pt = evalRes.result?.value;
    if (!pt) {
      throw new Error(`Element not found for target '${target}'. Take a fresh browser_snapshot first.`);
    }
    return pt;
  }

  private ensureAgentControl(tabId: string): void {
    if (this.browser.isAgentPaused(tabId)) throw new Error('User paused agent control on this browser tab. Wait for the user to resume.');
  }

  private async pauseForVisibleAction(tabId: string, duration: number): Promise<void> {
    const epoch = this.browser.getAgentControlEpoch(tabId);
    await new Promise<void>((resolve) => setTimeout(resolve, duration));
    this.ensureAgentControl(tabId);
    if (this.browser.getAgentControlEpoch(tabId) !== epoch) {
      throw new Error('Browser action was interrupted when the user took over.');
    }
  }

  private async dispatchPointer(
    tabId: string,
    wc: WebContents,
    event: {
      type: 'mouseMoved' | 'mousePressed' | 'mouseReleased';
      x: number;
      y: number;
      button?: string;
      buttons?: number;
      clickCount?: number;
    },
  ) {
    if (event.type !== 'mouseReleased') this.ensureAgentControl(tabId);
    const dispatch = () => wc.debugger.sendCommand('Input.dispatchMouseEvent', event);
    if (event.type === 'mousePressed' && this.browser.isHostedTab(tabId, wc)) await pressKeepingAppFocus(wc, dispatch);
    else await dispatch();
    if (event.type !== 'mouseReleased') {
      if (event.type === 'mousePressed') this.browser.reportAgentActivity(tabId, 'clicking');
      this.browser.reportAgentPointer(tabId, wc, event.x, event.y, event.type === 'mousePressed' ? 'click' : 'move');
    }
  }

  /**
   * Glide the pointer to a point the way a hand would: a gently curved path,
   * easing out of the start and into the target, with real mouse-move events so
   * hover states fire along the way. Off-screen (non-hosted) tabs jump at once.
   */
  private async movePointerTo(tabId: string, wc: WebContents, to: { x: number; y: number }, buttons?: number) {
    const hosted = this.browser.isHostedTab(tabId, wc);
    const from = this.pointerPositions.get(tabId) ?? { x: Math.max(8, to.x - 140), y: to.y + 90 };
    this.pointerPositions.set(tabId, { x: to.x, y: to.y });
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.hypot(dx, dy);
    if (!hosted || distance < 4) {
      await this.dispatchPointer(tabId, wc, { type: 'mouseMoved', x: to.x, y: to.y, buttons });
      return;
    }
    const duration = Math.min(260, 100 + distance * 0.15);
    const stepMs = 16;
    const steps = Math.max(4, Math.round(duration / stepMs));
    // One bend per move, up to ~12% of the distance, either side.
    const bend = (Math.random() < 0.5 ? -1 : 1) * Math.min(80, distance * 0.12) * (0.4 + Math.random() * 0.6);
    const cx = (from.x + to.x) / 2 + (-dy / distance) * bend;
    const cy = (from.y + to.y) / 2 + (dx / distance) * bend;
    for (let i = 1; i <= steps; i++) {
      const raw = i / steps;
      const t = raw < 0.5 ? 4 * raw ** 3 : 1 - (-2 * raw + 2) ** 3 / 2; // easeInOutCubic
      const u = 1 - t;
      const x = u * u * from.x + 2 * u * t * cx + t * t * to.x;
      const y = u * u * from.y + 2 * u * t * cy + t * t * to.y;
      await this.dispatchPointer(tabId, wc, { type: 'mouseMoved', x, y, buttons });
      if (i < steps) await this.pauseForVisibleAction(tabId, stepMs);
    }
    // A short settle before the hand commits to the click or the keys.
    await this.pauseForVisibleAction(tabId, 20 + Math.random() * 20);
  }

  private async toolClick(tabId: string, args: Record<string, unknown>) {
    const { wc, state } = await this.ensureDebugger(tabId);
    const target = String(args.target || args.ref || '');
    if (!target) throw new Error('target is required');
    const pt = await this.resolveTargetPoint(tabId, wc, state, target);
    const button = String(args.button || 'left');
    const clickCount = args.doubleClick ? 2 : 1;

    await this.movePointerTo(tabId, wc, pt);
    const hostedClick = this.browser.isHostedTab(tabId, wc);
    for (let i = 1; i <= clickCount; i++) {
      await this.dispatchPointer(tabId, wc, {
        type: 'mousePressed',
        x: pt.x,
        y: pt.y,
        button,
        clickCount: i,
      });
      // A real press is held for a moment before the finger lifts.
      if (hostedClick) await this.pauseForVisibleAction(tabId, 25 + Math.random() * 15);
      await this.dispatchPointer(tabId, wc, {
        type: 'mouseReleased',
        x: pt.x,
        y: pt.y,
        button,
        clickCount: i,
      });
    }
    await new Promise((r) => setTimeout(r, 150));
    return { content: [{ type: 'text', text: `Clicked ${target} at (${Math.round(pt.x)}, ${Math.round(pt.y)})` }] };
  }

  private async toolHover(tabId: string, args: Record<string, unknown>) {
    const { wc, state } = await this.ensureDebugger(tabId);
    const target = String(args.target || args.ref || '');
    const pt = await this.resolveTargetPoint(tabId, wc, state, target);
    await this.movePointerTo(tabId, wc, pt);
    return { content: [{ type: 'text', text: `Hovered ${target}` }] };
  }

  private async toolType(tabId: string, args: Record<string, unknown>, totalMs = TYPE_TOTAL_MS) {
    const { wc, state } = await this.ensureDebugger(tabId);
    const target = String(args.target || args.ref || '');
    const text = String(args.text ?? '');
    let typingPoint: { x: number; y: number } | undefined;
    if (target) {
      const pt = await this.resolveTargetPoint(tabId, wc, state, target);
      typingPoint = pt;
      await this.movePointerTo(tabId, wc, pt);
      if (pt.backendNodeId != null) {
        await wc.debugger.sendCommand('DOM.focus', { backendNodeId: pt.backendNodeId }).catch(() => {});
      }
      await this.dispatchPointer(tabId, wc, {
        type: 'mousePressed',
        x: pt.x,
        y: pt.y,
        button: 'left',
        clickCount: 1,
      });
      await this.dispatchPointer(tabId, wc, {
        type: 'mouseReleased',
        x: pt.x,
        y: pt.y,
        button: 'left',
        clickCount: 1,
      });
    }

    if (!typingPoint) {
      const focused = await wc.debugger.sendCommand('Runtime.evaluate', {
        expression: `(() => {
          let element = document.activeElement;
          while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
          if (!element || element === document.body || element === document.documentElement) return;
          const rect = element.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`,
        returnByValue: true,
      }).catch(() => undefined) as { result?: { value?: { x: number; y: number } } } | undefined;
      typingPoint = focused?.result?.value;
    }
    if (typingPoint) {
      this.browser.reportAgentPointer(tabId, wc, typingPoint.x, typingPoint.y, 'type');
    }
    this.browser.reportAgentActivity(tabId, 'typing');

    this.ensureAgentControl(tabId);
    // Refuse to type when nothing in THIS page can receive text, so keystrokes
    // can't land in the app (e.g. another project's composer).
    const editable = await wc.debugger.sendCommand('Runtime.evaluate', {
      expression: `(() => {
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        if (!el || el === document.body || el === document.documentElement) return false;
        return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT|IFRAME|CANVAS|EMBED)$/.test(el.tagName) || el.getAttribute('role') === 'textbox';
      })()`,
      returnByValue: true,
    }).catch(() => undefined) as { result?: { value?: boolean } } | undefined;
    if (editable?.result?.value === false) {
      throw new Error(`Nothing editable is focused in this tab${target ? ` after clicking '${target}'` : ''}; click a text field first. Nothing was typed.`);
    }
    if (args.clear || (target && args.clear !== false && await this.holdsOldSearch(wc))) {
      await this.dispatchSelectAll(tabId, wc, state);
      await this.dispatchKey(tabId, wc, state, 'Backspace');
    }

    const hosted = this.browser.isHostedTab(tabId, wc);
    if (!args.slowly) {
      // Type like a person: one letter at a time with uneven timing and a
      // slightly longer beat at spaces and punctuation. Never pasted at once.
      const segments = Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment);
      const { perStep, stepMs } = typingPace(segments.length, totalMs);
      for (let index = 0; index < segments.length; index += perStep) {
        const step = segments.slice(index, index + perStep).join('');
        const beat = perStep === 1 && /[\s.,;:!?]/.test(step) ? 1.6 : 1;
        await this.pauseForVisibleAction(tabId, stepMs * (0.5 + Math.random()) * beat);
        if (hosted) await insertHostedText(wc, state.frameSessions, step);
        else await wc.debugger.sendCommand('Input.insertText', { text: step });
      }
    } else {
      for (const ch of text) {
        this.ensureAgentControl(tabId);
        // Only plain ASCII characters have a key of their own to press.
        if (hosted && !/^[ -~]$/.test(ch)) await insertHostedText(wc, state.frameSessions, ch);
        else await this.dispatchKey(tabId, wc, state, ch);
      }
    }

    if (args.submit) {
      this.ensureAgentControl(tabId);
      await this.dispatchKey(tabId, wc, state, 'Enter');
    }
    return { content: [{ type: 'text', text: `Typed ${text.length} characters into ${target || 'focused element'}` }] };
  }

  /** Whether the focused field is a search box with an earlier search in it, which a new one replaces. */
  private async holdsOldSearch(wc: WebContents): Promise<boolean> {
    const answer = await wc.debugger.sendCommand('Runtime.evaluate', {
      expression: `(() => {
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName) || !el.value) return false;
        return el.type === 'search' || el.getAttribute('role') === 'searchbox' || !!el.closest('[role="search"]')
          || /search/i.test([el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' '));
      })()`,
      returnByValue: true,
    }).catch(() => undefined) as { result?: { value?: boolean } } | undefined;
    return answer?.result?.value === true;
  }

  private async toolFillForm(tabId: string, args: Record<string, unknown>) {
    const fields = Array.isArray(args.fields) ? (args.fields as Array<Record<string, unknown>>) : [];
    const perField = Math.min(TYPE_TOTAL_MS, TYPE_FORM_TOTAL_MS / Math.max(1, fields.length));
    for (const f of fields) {
      const type = String(f.type || 'textbox');
      const target = String(f.target || f.ref || '');
      const value = String(f.value ?? '');
      if (type === 'combobox') {
        await this.toolSelectOption(tabId, { target, values: [value] });
      } else if (type === 'checkbox' || type === 'radio') {
        await this.toolClick(tabId, { target });
      } else {
        await this.toolType(tabId, { target, text: value }, perField);
      }
    }
    return { content: [{ type: 'text', text: `Filled ${fields.length} form field(s).` }] };
  }

  private async toolSelectOption(tabId: string, args: Record<string, unknown>) {
    const { wc, state } = await this.ensureDebugger(tabId);
    const target = String(args.target || args.ref || '');
    const values = Array.isArray(args.values) ? args.values.map(String) : [];
    const pt = await this.resolveTargetPoint(tabId, wc, state, target);
    if (!pt.objectId) throw new Error(`Could not resolve select element '${target}'`);
    await wc.debugger.sendCommand('Runtime.callFunctionOn', {
      objectId: pt.objectId,
      functionDeclaration: `function(vals) {
        const set = new Set(vals);
        for (const opt of Array.from(this.options || [])) {
          opt.selected = set.has(opt.value) || set.has(opt.text);
        }
        this.dispatchEvent(new Event('input', { bubbles: true }));
        this.dispatchEvent(new Event('change', { bubbles: true }));
      }`,
      arguments: [{ value: values }],
    });
    return { content: [{ type: 'text', text: `Selected option(s) ${values.join(', ')} on ${target}` }] };
  }

  private async dispatchKey(tabId: string, wc: WebContents, state: TabCdpState, keyName: string) {
    if (this.browser.isHostedTab(tabId, wc)) {
      await pressHostedKey(wc, state.frameSessions, keyName, (sessionId) => this.sendCdpKey(wc, keyName, sessionId));
    } else {
      await this.sendCdpKey(wc, keyName);
    }
  }

  private async dispatchSelectAll(tabId: string, wc: WebContents, state: TabCdpState) {
    const mac = process.platform === 'darwin'; // Meta on macOS, Ctrl on Windows/Linux
    const key = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: mac ? 4 : 2 };
    const overCdp = async (sessionId?: string) => {
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key }, sessionId);
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...key }, sessionId);
    };
    if (this.browser.isHostedTab(tabId, wc)) {
      await pressHostedKey(wc, state.frameSessions, 'a', overCdp, [mac ? 'meta' : 'control']);
    } else {
      await overCdp();
    }
  }

  private async sendCdpKey(wc: WebContents, keyName: string, sessionId?: string) {
    const special = SPECIAL_KEYS[keyName];
    if (special) {
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: special.key,
        code: special.code,
        windowsVirtualKeyCode: special.windowsVirtualKeyCode,
        text: special.text,
      }, sessionId);
      if (special.text) {
        await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
          type: 'char',
          text: special.text,
          key: special.key,
        }, sessionId);
      }
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: special.key,
        code: special.code,
        windowsVirtualKeyCode: special.windowsVirtualKeyCode,
      }, sessionId);
      return;
    }
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: keyName,
      text: keyName.length === 1 ? keyName : undefined,
    }, sessionId);
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName }, sessionId);
  }

  private async toolPressKey(tabId: string, args: Record<string, unknown>) {
    const { wc, state } = await this.ensureDebugger(tabId);
    const key = String(args.key || '');
    if (!key) throw new Error('key is required');
    if (this.browser.isHostedTab(tabId, wc)) {
      this.browser.reportAgentActivity(tabId, 'typing');
      await this.pauseForVisibleAction(tabId, 30 + Math.random() * 20);
    }
    await this.dispatchKey(tabId, wc, state, key);
    return { content: [{ type: 'text', text: `Pressed key ${key}` }] };
  }

  private async toolDrag(tabId: string, args: Record<string, unknown>) {
    const { wc, state } = await this.ensureDebugger(tabId);
    const start = await this.resolveTargetPoint(tabId, wc, state, String(args.startTarget || args.startRef || ''));
    const end = await this.resolveTargetPoint(tabId, wc, state, String(args.endTarget || args.endRef || ''));
    await this.movePointerTo(tabId, wc, start);
    const hosted = this.browser.isHostedTab(tabId, wc);
    await this.dispatchPointer(tabId, wc, {
      type: 'mousePressed',
      x: start.x,
      y: start.y,
      button: 'left',
      clickCount: 1,
    });
    let point = start;
    try {
      if (hosted) await this.pauseForVisibleAction(tabId, 80);
      await this.movePointerTo(tabId, wc, end, 1);
      point = end;
    } finally {
      await this.dispatchPointer(tabId, wc, {
        type: 'mouseReleased',
        x: point.x,
        y: point.y,
        button: 'left',
        clickCount: 1,
      });
    }
    return { content: [{ type: 'text', text: 'Completed drag operation.' }] };
  }

  private async toolHandleDialog(tabId: string, args: Record<string, unknown>) {
    const { wc } = await this.ensureDebugger(tabId);
    await wc.debugger.sendCommand('Page.handleJavaScriptDialog', {
      accept: Boolean(args.accept),
      promptText: typeof args.promptText === 'string' ? args.promptText : undefined,
    });
    return { content: [{ type: 'text', text: args.accept ? 'Accepted dialog.' : 'Dismissed dialog.' }] };
  }

  private async toolWaitFor(tabId: string, args: Record<string, unknown>) {
    const { wc } = await this.ensureDebugger(tabId);
    if (typeof args.time === 'number' && args.time > 0) {
      const secs = args.time;
      await new Promise((r) => setTimeout(r, Math.min(secs * 1000, 30_000)));
      return { content: [{ type: 'text', text: `Waited ${secs}s.` }] };
    }
    const want = typeof args.text === 'string' ? args.text : null;
    const gone = typeof args.textGone === 'string' ? args.textGone : null;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const res = (await wc.debugger.sendCommand('Runtime.evaluate', {
        expression: 'document.body ? document.body.innerText : ""',
        returnByValue: true,
      })) as { result?: { value?: string } };
      const body = res.result?.value ?? '';
      if (want && body.includes(want)) {
        return { content: [{ type: 'text', text: `Found text: ${want}` }] };
      }
      if (gone && !body.includes(gone)) {
        return { content: [{ type: 'text', text: `Text disappeared: ${gone}` }] };
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('Timed out waiting for page condition');
  }

  private async toolResize(tabId: string, args: Record<string, unknown>) {
    const wc = this.browser.getTabWebContents(tabId);
    if (wc && this.browser.isHostedTab(tabId, wc)) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'This tab follows its browser panel size. Resize the panel or select a device preset in Preview to change the viewport.' }],
      };
    }
    const width = Number(args.width || 1280);
    const height = Number(args.height || 800);
    this.browser.setDeviceEmulation(tabId, { enabled: true, width, height, deviceScaleFactor: 1, mobile: width < 600 });
    return { content: [{ type: 'text', text: `Resized viewport to ${width}x${height}` }] };
  }

  private async toolEvaluate(tabId: string, args: Record<string, unknown>) {
    const { wc, state } = await this.ensureDebugger(tabId);
    const fn = String(args.function || '');
    if (!fn) throw new Error('function is required');
    const target = typeof args.target === 'string' ? args.target : typeof args.ref === 'string' ? args.ref : '';

    let result: { result?: { value?: unknown; description?: string }; exceptionDetails?: { text?: string } };
    if (target) {
      const pt = await this.resolveTargetPoint(tabId, wc, state, target);
      if (!pt.objectId) throw new Error(`Could not resolve element '${target}'`);
      result = (await wc.debugger.sendCommand('Runtime.callFunctionOn', {
        objectId: pt.objectId,
        functionDeclaration: fn,
        returnByValue: true,
        awaitPromise: true,
      })) as typeof result;
    } else {
      result = (await wc.debugger.sendCommand('Runtime.evaluate', {
        expression: `(${fn})()`,
        returnByValue: true,
        awaitPromise: true,
      })) as typeof result;
    }

    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || 'Evaluation threw an exception');
    }
    const text =
      result.result?.value !== undefined
        ? JSON.stringify(result.result.value, null, 2)
        : String(result.result?.description ?? 'undefined');
    return { content: [{ type: 'text', text }] };
  }

  private async toolScreenshot(tabId: string, args: Record<string, unknown>) {
    const { wc } = await this.ensureDebugger(tabId);
    const format = args.type === 'jpeg' ? 'jpeg' : 'png';
    const res = (await wc.debugger.sendCommand('Page.captureScreenshot', {
      format,
      captureBeyondViewport: Boolean(args.fullPage),
    })) as { data?: string };
    if (!res.data) throw new Error('Failed to capture screenshot');
    return {
      content: [
        { type: 'image', data: res.data, mimeType: format === 'jpeg' ? 'image/jpeg' : 'image/png' },
        { type: 'text', text: `Captured ${format.toUpperCase()} screenshot of ${wc.getURL()}` },
      ],
    };
  }

  private async toolConsoleMessages(tabId: string, args: Record<string, unknown>) {
    const { state } = await this.ensureDebugger(tabId);
    const level = String(args.level || 'info');
    const rank: Record<string, number> = { error: 0, warning: 1, info: 2, debug: 3 };
    const maxRank = rank[level] ?? 2;
    const filtered = state.consoleLogs.filter((l) => (rank[l.level] ?? 2) <= maxRank);
    const lines = filtered.map((l) => `[${l.level.toUpperCase()}] ${l.text}`);
    return {
      content: [{ type: 'text', text: lines.length ? lines.join('\n') : 'No console messages.' }],
    };
  }

  private async toolNetworkRequests(tabId: string, args: Record<string, unknown>) {
    const { state } = await this.ensureDebugger(tabId);
    const includeStatic = Boolean(args.static);
    const filterRe = typeof args.filter === 'string' && args.filter ? new RegExp(args.filter) : null;
    const filtered = state.networkLog.filter((r) => {
      if (!includeStatic && STATIC_RESOURCE_TYPES.has(r.resourceType) && (r.status ?? 200) < 400) {
        return false;
      }
      if (filterRe && !filterRe.test(r.url)) return false;
      return true;
    });
    const lines = filtered.map(
      (r) => `${r.index}. [${r.method}] ${r.url} => ${r.failed ? `FAILED (${r.failed})` : r.status ?? 'pending'}`,
    );
    return {
      content: [{ type: 'text', text: lines.length ? lines.join('\n') : 'No network requests recorded.' }],
    };
  }

  private async toolNetworkRequest(tabId: string, args: Record<string, unknown>) {
    const { wc, state } = await this.ensureDebugger(tabId);
    const index = Number(args.index || 0);
    const entry = state.networkLog.find((r) => r.index === index);
    if (!entry) throw new Error(`Network request #${index} not found`);

    let responseBody: string | undefined;
    try {
      const body = (await wc.debugger.sendCommand('Network.getResponseBody', {
        requestId: entry.requestId,
      })) as { body?: string; base64Encoded?: boolean };
      responseBody = body.base64Encoded ? `[base64, ${(body.body || '').length} chars]` : body.body;
    } catch {
      // body may not be available
    }

    const part = typeof args.part === 'string' ? args.part : null;
    if (part === 'request-headers') {
      return { content: [{ type: 'text', text: JSON.stringify(entry.requestHeaders ?? {}, null, 2) }] };
    }
    if (part === 'request-body') {
      return { content: [{ type: 'text', text: entry.requestBody ?? '' }] };
    }
    if (part === 'response-headers') {
      return { content: [{ type: 'text', text: JSON.stringify(entry.responseHeaders ?? {}, null, 2) }] };
    }
    if (part === 'response-body') {
      return { content: [{ type: 'text', text: responseBody ?? '' }] };
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              url: entry.url,
              method: entry.method,
              status: entry.status,
              requestHeaders: entry.requestHeaders,
              requestBody: entry.requestBody,
              responseHeaders: entry.responseHeaders,
              responseBody: responseBody?.slice(0, 16_000),
            },
            null,
            2,
          ),
        },
      ],
    };
  }
}
