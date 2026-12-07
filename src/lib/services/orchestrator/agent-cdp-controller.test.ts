import { describe, expect, it, vi } from 'vitest';
import { AgentCdpController } from '../../../../electron/browser/AgentCdpController';
import type { BrowserManager } from '../../../../electron/browser/BrowserManager';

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
});
