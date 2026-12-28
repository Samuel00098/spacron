import { describe, expect, it, vi } from 'vitest';
import { AgentCdpController, typingPace } from './AgentCdpController';
import type { BrowserManager } from './BrowserManager';

describe('AgentCdpController.endAgentTurn', () => {
  it('takes the name off that agent\'s tabs only', () => {
    const setTabAgentControl = vi.fn();
    const browser = {
      listTabs: () => [
        { id: 'a', ownerAgent: { sessionId: 'agent-1', name: 'A' } },
        { id: 'b', ownerAgent: { sessionId: 'agent-2', name: 'B' } },
        { id: 'c', ownerAgent: null },
      ],
      setTabAgentControl,
    };
    new AgentCdpController(browser as unknown as BrowserManager).endAgentTurn('agent-1');
    expect(setTabAgentControl.mock.calls).toEqual([['a', null]]);
  });
});

describe('agent browser screenshots', () => {
  it('captures the selected Preview tab without taking control or revealing it', async () => {
    const sendCommand = vi.fn().mockResolvedValue({ data: 'screenshot' });
    const contents = {
      isDestroyed: () => false,
      getURL: () => 'http://localhost:3000/',
      debugger: {
        isAttached: () => true,
        removeAllListeners: vi.fn(),
        on: vi.fn(),
        sendCommand,
      },
    };
    const browser = {
      getActiveTabId: () => 'preview-tab',
      getTabWebContents: vi.fn().mockReturnValue(contents),
      isHostedTab: () => true,
      isAgentPaused: () => false,
      requestRevealPreview: vi.fn(),
      setTabAgentControl: vi.fn(),
    };
    const controller = new AgentCdpController(browser as unknown as BrowserManager);
    controller.setDefaultAgentBrowserAutoShow(false);

    const result = await controller.callTool('browser_take_screenshot', { scope: 'preview' }, { agentId: 'claude' });

    expect(result.content[0]).toEqual({ type: 'image', data: 'screenshot', mimeType: 'image/png' });
    expect(browser.getTabWebContents).toHaveBeenCalledWith('preview-tab');
    expect(sendCommand).toHaveBeenCalledWith('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    expect(browser.requestRevealPreview).not.toHaveBeenCalled();
    expect(browser.setTabAgentControl).not.toHaveBeenCalled();
  });

  it('keeps Arena hidden with project auto-show enabled', async () => {
    const browser = {
      listTabs: vi.fn().mockReturnValue([]),
      createHiddenTab: vi.fn().mockReturnValue({ id: 'private' }),
      requestOpenPreview: vi.fn(),
    };
    const controller = new AgentCdpController(browser as unknown as BrowserManager);
    controller.setDefaultAgentBrowserAutoShow(true);
    await controller.callTool('browser_tabs', { action: 'new' }, {
      agentId: 'arena-ss_1', hidden: true, partition: 'spacron-arena-ss_1', forceNewTab: true,
    });
    expect(browser.listTabs).toHaveBeenCalledWith({ hiddenOwnerAgentId: 'arena-ss_1' });
    expect(browser.createHiddenTab).toHaveBeenCalledWith(expect.objectContaining({ partition: 'spacron-arena-ss_1' }));
    expect(browser.requestOpenPreview).not.toHaveBeenCalled();
  });

  it('keeps a project agent tab in the background with auto-show off', async () => {
    const browser = {
      listTabs: () => [],
      createHiddenTab: vi.fn().mockReturnValue({ id: 'hidden-tab', url: 'about:blank' }),
      requestOpenPreview: vi.fn(),
    };
    const controller = new AgentCdpController(browser as unknown as BrowserManager);
    controller.setDefaultAgentBrowserAutoShow(false);

    const result = await controller.callTool('browser_tabs', { action: 'new' }, { agentId: 'claude', hidden: false });

    expect(result.isError).toBeUndefined();
    expect(browser.createHiddenTab).toHaveBeenCalledOnce();
    expect(browser.requestOpenPreview).not.toHaveBeenCalled();
  });

  describe('an agent whose chat is not on screen', () => {
    const agent = { agentId: 'agent-7', agentName: 'Codex', hidden: false };
    const setup = (place: 'behind' | 'elsewhere', attached = true) => {
      const opened: string[] = [];
      const browser = {
        listTabs: vi.fn().mockReturnValue([{ id: 'yours', url: 'http://localhost:3000/', ownerAgent: null }]),
        getActiveTabId: vi.fn().mockReturnValue('yours'),
        isTabHidden: () => false,
        isHostedTab: () => true,
        isAgentPaused: () => false,
        createHiddenTab: vi.fn().mockReturnValue({ id: 'hidden-tab', url: 'about:blank' }),
        requestOpenPreview: vi.fn((_url: string, opts: { tabId: string }) => { opened.push(opts.tabId); }),
        requestRevealPreview: vi.fn(),
        waitForGuestTab: vi.fn(async (_ms: number, opts: { tabId: string }) => (attached ? opts.tabId : null)),
        getTabWebContents: vi.fn().mockReturnValue({ getURL: () => 'about:blank' }),
        navigate: vi.fn().mockResolvedValue(undefined),
        selectTab: vi.fn(),
        setTabAgentControl: vi.fn(),
        listSleepingTabs: vi.fn().mockReturnValue([]),
        wakeTab: vi.fn().mockResolvedValue(true),
      };
      const controller = new AgentCdpController(browser as unknown as BrowserManager);
      controller.setDefaultAgentBrowserAutoShow(true);
      controller.setAgentChatPlaces({ 'agent-7': place });
      return { browser, controller, opened };
    };

    it('opens a page of its own and leaves yours alone', async () => {
      const { browser, controller, opened } = setup('behind');
      const result = await controller.callTool('browser_tabs', { action: 'new', url: 'http://localhost:3000/' }, agent);
      expect(result.isError).toBeUndefined();
      expect(browser.requestOpenPreview).toHaveBeenCalledWith('about:blank',
        expect.objectContaining({ agentId: 'agent-7', newTab: true, tabId: expect.stringMatching(/^preview-tab-/) }));
      expect(browser.navigate).toHaveBeenCalledWith(opened[0], 'http://localhost:3000/');
      expect(browser.setTabAgentControl.mock.calls.map(([id]) => id)).not.toContain('yours');
      expect(browser.selectTab).not.toHaveBeenCalled();
      expect(browser.createHiddenTab).not.toHaveBeenCalled();
    });

    const open = { action: 'new', url: 'http://localhost:5173/' };
    const others = (browser: ReturnType<typeof setup>['browser']) => {
      browser.listTabs.mockReturnValue([{ id: 'shared', url: open.url, ownerAgent: null }]);
      browser.getTabWebContents.mockReturnValue({ getURL: () => open.url, isDestroyed: () => false });
    };

    it('shares a page another chat of the project has open, without showing it here', async () => {
      const { browser, controller } = setup('behind');
      others(browser);
      await controller.callTool('browser_tabs', open, agent);
      expect(browser.requestOpenPreview).not.toHaveBeenCalled();
      expect(browser.selectTab).not.toHaveBeenCalled();
      expect(browser.requestRevealPreview).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'agent-7', tabId: 'shared' }));
    });

    it('takes a page from another agent only once that agent is done', async () => {
      const { browser, controller } = setup('behind');
      others(browser);
      controller.setAgentChatPlaces({ 'agent-7': 'behind', 'agent-8': 'behind' });
      await controller.callTool('browser_tabs', open, { ...agent, agentId: 'agent-8' });
      await controller.callTool('browser_tabs', open, agent);
      expect(browser.requestOpenPreview).toHaveBeenCalledOnce();

      controller.endAgentTurn('agent-8');
      await controller.callTool('browser_tabs', open, { ...agent, agentId: 'agent-7' });
      expect(browser.requestOpenPreview).toHaveBeenCalledOnce();
      expect(browser.setTabAgentControl).toHaveBeenLastCalledWith('shared', { sessionId: 'agent-7', name: 'Codex' });
    });

    it('loads a sleeping page again instead of opening a copy', async () => {
      const { browser, controller } = setup('behind');
      browser.listSleepingTabs.mockReturnValue([{ id: 'asleep', url: open.url, partition: 'persist:spacron-browser' }]);
      await controller.callTool('browser_tabs', open, agent);
      expect(browser.wakeTab).toHaveBeenCalledWith('asleep');
      expect(browser.requestOpenPreview).not.toHaveBeenCalled();
      expect(browser.setTabAgentControl).toHaveBeenLastCalledWith('asleep', { sessionId: 'agent-7', name: 'Codex' });
    });

    it('works in a hidden page when its own cannot load', async () => {
      const { browser, controller } = setup('behind', false);
      await controller.callTool('browser_tabs', { action: 'new' }, agent);
      expect(browser.createHiddenTab).toHaveBeenCalledOnce();
      expect(browser.selectTab).not.toHaveBeenCalled();
    });

    it('works in a hidden page when its chat is in another project', async () => {
      const { browser, controller } = setup('elsewhere');
      await controller.callTool('browser_tabs', { action: 'new' }, agent);
      expect(browser.createHiddenTab).toHaveBeenCalledOnce();
      expect(browser.requestOpenPreview).not.toHaveBeenCalled();
    });
  });

  describe('No Project chat', () => {
    const chat = { agentId: 'chat-1', agentName: 'Chat', partition: 'spacron-chat-1', forceNewTab: true, hidden: false };
    const fakeBrowser = () => ({
      listTabs: vi.fn().mockReturnValue([]),
      createHiddenTab: vi.fn().mockReturnValue({ id: 'hidden-tab', url: 'about:blank' }),
      requestOpenPreview: vi.fn(),
      waitForGuestTab: vi.fn().mockResolvedValue('chat-tab'),
      getTabWebContents: vi.fn().mockReturnValue({ getURL: () => 'about:blank' }),
      setTabAgentControl: vi.fn(),
      listSleepingTabs: () => [],
    });

    it('opens its tab in the right sidebar', async () => {
      const browser = fakeBrowser();
      const controller = new AgentCdpController(browser as unknown as BrowserManager);
      controller.setDefaultAgentBrowserAutoShow(true);
      const result = await controller.callTool('browser_tabs', { action: 'new' }, chat);
      expect(result.isError).toBeUndefined();
      expect(browser.requestOpenPreview).toHaveBeenCalledWith('about:blank',
        expect.objectContaining({ partition: 'spacron-chat-1', newTab: true, snapToSidebar: true }));
      expect(browser.createHiddenTab).not.toHaveBeenCalled();
    });

    it('works in the background with auto-show off', async () => {
      const browser = fakeBrowser();
      const controller = new AgentCdpController(browser as unknown as BrowserManager);
      controller.setDefaultAgentBrowserAutoShow(false);
      await controller.callTool('browser_tabs', { action: 'new' }, chat);
      expect(browser.createHiddenTab).toHaveBeenCalledOnce();
      expect(browser.requestOpenPreview).not.toHaveBeenCalled();
    });

    it('leaves a bot in its own pane', async () => {
      const browser = fakeBrowser();
      const controller = new AgentCdpController(browser as unknown as BrowserManager);
      controller.setDefaultAgentBrowserAutoShow(true);
      await controller.callTool('browser_tabs', { action: 'new' }, { ...chat, partition: 'spacron-bot-1' });
      expect(browser.requestOpenPreview).toHaveBeenCalledWith('about:blank',
        expect.objectContaining({ partition: 'spacron-bot-1', snapToSidebar: false }));
    });

    it('refuses to navigate a paused bot tab when opening another page on its site', async () => {
      const partition = 'spacron-bot-1';
      const browser = {
        ...fakeBrowser(),
        listTabs: () => [{ id: 'paused', partition, url: 'https://example.com/' }],
        wakeTab: vi.fn().mockResolvedValue(true),
        isAgentPaused: (id: string) => id === 'paused',
        navigate: vi.fn().mockResolvedValue(undefined),
      };
      const controller = new AgentCdpController(browser as unknown as BrowserManager);
      const result = await controller.callTool('browser_tabs',
        { action: 'new', url: 'https://example.com/docs' }, { ...chat, partition });
      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({ text: expect.stringContaining('User paused') });
      expect(browser.navigate).not.toHaveBeenCalled();
      expect(browser.setTabAgentControl).not.toHaveBeenCalled();
    });
  });
});

describe('agent browser typing', () => {
  function setup(takeOverAfter = Infinity) {
    const typed: string[] = [];
    const contents = {
      debugger: {
        sendCommand: vi.fn(async (method: string, params?: { text?: string }) => {
          if (method === 'Input.insertText') typed.push(params?.text ?? '');
          return {};
        }),
      },
    };
    const browser = {
      isHostedTab: () => false,
      reportAgentActivity: vi.fn(),
      reportAgentPointer: vi.fn(),
      getAgentControlEpoch: () => 1,
    };
    const controller = new AgentCdpController(browser as unknown as BrowserManager) as unknown as {
      ensureDebugger: unknown;
      ensureAgentControl: unknown;
      toolType: (tabId: string, args: Record<string, unknown>, totalMs?: number) => Promise<unknown>;
    };
    controller.ensureDebugger = async () => ({ wc: contents, state: { frameSessions: new Map(), refs: new Map() } });
    controller.ensureAgentControl = () => {
      if (typed.length >= takeOverAfter) throw new Error('The user took over.');
    };
    return { controller, typed };
  }

  it('types one letter at a time, keeping an emoji whole', async () => {
    const { controller, typed } = setup();
    await controller.toolType('tab', { text: 'Hi 👍🏽!' }, 100);
    expect(typed).toEqual(['H', 'i', ' ', '👍🏽', '!']);
  });

  it('replaces an earlier search in a search box, and nothing else', async () => {
    const { controller, typed } = setup();
    const inner = controller as unknown as Record<string, unknown>;
    const cleared = vi.fn();
    inner.resolveTargetPoint = async () => ({ x: 1, y: 1 });
    inner.movePointerTo = async () => {};
    inner.dispatchPointer = async () => {};
    inner.dispatchKey = async () => {};
    inner.dispatchSelectAll = cleared;
    inner.holdsOldSearch = async () => false;
    await controller.toolType('tab', { target: 'e1', text: 'a' }, 100);
    expect(cleared).not.toHaveBeenCalled();
    inner.holdsOldSearch = async () => true;
    await controller.toolType('tab', { target: 'e1', text: 'b' }, 100);
    expect(cleared).toHaveBeenCalledOnce();
    expect(typed).toEqual(['a', 'b']);
  });

  it('stops when the user takes over', async () => {
    const { controller, typed } = setup(2);
    await expect(controller.toolType('tab', { text: 'hello' }, 100)).rejects.toThrow('took over');
    expect(typed).toEqual(['h', 'e']);
  });

  it('speeds up for long text and only then takes several letters at once', () => {
    expect(typingPace(30)).toEqual({ perStep: 1, stepMs: 14 });
    expect(typingPace(300)).toEqual({ perStep: 1, stepMs: 4000 / 300 });
    const long = typingPace(10_000);
    expect(long.perStep).toBeGreaterThan(1);
    expect(Math.ceil(10_000 / long.perStep) * long.stepMs).toBeLessThan(4_100);
  });
});

it('reuses visible bot tabs on first navigation and when switching sites', async () => {
  const partition = 'spacron-bot-scout';
  const ctx = { agentId: 'bot-run-next', partition, forceNewTab: true };
  const tabs = [
    { id: 'foreign', partition: 'spacron-bot-other', url: 'https://a.test/docs' },
    { id: 'a', partition, url: 'https://a.test/' },
    { id: 'b', partition, url: 'https://b.test/' },
  ];
  const browser = {
    listTabs: ({ partition: key }: { partition?: string } = {}) =>
      tabs.filter(t => !key || t.partition === key),
    isAgentPaused: () => false,
    isHostedTab: () => true,
    isTabHidden: () => false,
    getTabWebContents: () => ({ isDestroyed: () => false }),
    requestRevealPreview: vi.fn(),
    setTabAgentControl: vi.fn(),
  };
  const controller = new AgentCdpController(browser as unknown as BrowserManager);
  expect(await controller['resolveTabForAgent'](ctx, true, 'https://a.test/docs')).toBe('a');
  expect(await controller['resolveTabForAgent'](ctx, true, 'https://b.test/news')).toBe('b');
  expect(browser.requestRevealPreview).toHaveBeenLastCalledWith(expect.objectContaining({ tabId: 'b' }));
});
