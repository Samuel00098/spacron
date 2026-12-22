import { describe, expect, it, vi } from 'vitest';
import { AgentCdpController } from './AgentCdpController';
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

  describe('No Project chat', () => {
    const chat = { agentId: 'chat-1', agentName: 'Chat', partition: 'spacron-chat-1', forceNewTab: true, hidden: false };
    const fakeBrowser = () => ({
      listTabs: vi.fn().mockReturnValue([]),
      createHiddenTab: vi.fn().mockReturnValue({ id: 'hidden-tab', url: 'about:blank' }),
      requestOpenPreview: vi.fn(),
      waitForGuestTab: vi.fn().mockResolvedValue('chat-tab'),
      getTabWebContents: vi.fn().mockReturnValue({ getURL: () => 'about:blank' }),
      setTabAgentControl: vi.fn(),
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
  });
});
