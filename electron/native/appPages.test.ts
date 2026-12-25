import { expect, it, vi } from 'vitest';
import { AppPages, DASH_IDENTITY_BASE } from './appPages';

const page = () => ({ send: vi.fn(), isDestroyed: vi.fn(() => false) });

it('sends a reply only to the page that asked, and news to every page', () => {
  const pages = new AppPages();
  const [main, dash] = [page(), page()];
  pages.attach('main', main);
  pages.attach('dash', dash);
  pages.toChannel('json', 'ch_dash_1_0', 'a');
  expect(dash.send).toHaveBeenCalledWith('spacron:channel-json', 'ch_dash_1_0', 'a');
  expect(main.send).not.toHaveBeenCalled();
  pages.toChannel('binary', 'ch_main_1_0', 'b');
  expect(main.send).toHaveBeenCalledWith('spacron:channel-binary', 'ch_main_1_0', 'b');
  expect(dash.send).toHaveBeenCalledTimes(1);
  pages.broadcast('news', 1);
  for (const each of [main, dash]) expect(each.send).toHaveBeenLastCalledWith('spacron:event', 'news', 1);

  // Its reply must not land in the main window once it is gone.
  dash.isDestroyed.mockReturnValue(true);
  main.send.mockClear();
  pages.toChannel('json', 'ch_dash_1_0', 'late');
  expect(main.send).not.toHaveBeenCalled();
});

it('lets one page at a time run Dash, and a closed window cannot remove the one that replaced it', () => {
  const pages = new AppPages();
  const [old, main, dash] = [page(), page(), page()];
  expect(pages.runsDash()).toBeNull();
  pages.attach('main', old);
  pages.attach('main', main);
  pages.detach('main', old);
  expect(pages.runsDash()).toBe(main);
  pages.attach('dash', dash);
  expect(pages.runsDash()).toBe(dash);
  pages.detach('dash', dash);
  expect(pages.runsDash()).toBe(main);
});

it('routes desktop permission requests only to the owner page, and reports missing owners', () => {
  const pages = new AppPages();
  const [main, dash] = [page(), page()];
  pages.attach('main', main);
  pages.attach('dash', dash);

  // Dash-owned requests: pill listing, Dash voice call, and Dash virtual-pane session ids.
  const pillReq = { requestId: 'r1', sessionId: null, chatId: 'pill:abc' };
  const voiceDashReq = { requestId: 'r2', sessionId: null, chatId: 'voice:dash:xyz' };
  const dashSessionReq = { requestId: 'r3', sessionId: DASH_IDENTITY_BASE + 1, chatId: null };
  // Main-owned requests: main chat session, main Live Voice, main terminal.
  const mainChatReq = { requestId: 'r4', sessionId: 0x8000_0000 + 1001, chatId: null };
  const mainVoiceReq = { requestId: 'r5', sessionId: null, chatId: 'voice:main-1' };
  const mainTermReq = { requestId: 'r6', sessionId: 12, chatId: null };

  for (const req of [pillReq, voiceDashReq, dashSessionReq]) {
    expect(pages.routeDesktopGrant(req, true)).toBe(true);
    expect(dash.send).toHaveBeenLastCalledWith('spacron:event', 'mcp:desktop-grant-request', req);
  }
  expect(main.send).not.toHaveBeenCalled();

  for (const req of [mainChatReq, mainVoiceReq, mainTermReq]) {
    expect(pages.routeDesktopGrant(req, true)).toBe(true);
    expect(main.send).toHaveBeenLastCalledWith('spacron:event', 'mcp:desktop-grant-request', req);
  }
  expect(dash.send).toHaveBeenCalledTimes(3);

  // When the owner page is gone, routeDesktopGrant returns false so main.ts refuses it immediately.
  pages.detach('dash', dash);
  expect(pages.routeDesktopGrant(dashSessionReq, true)).toBe(false);
  expect(main.send).toHaveBeenCalledTimes(3);

  // In single-window mode, everything routes to main.
  expect(pages.routeDesktopGrant(pillReq, false)).toBe(true);
  expect(main.send).toHaveBeenLastCalledWith('spacron:event', 'mcp:desktop-grant-request', pillReq);
});
