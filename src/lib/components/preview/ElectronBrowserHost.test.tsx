// @vitest-environment jsdom
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ElectronBrowserHost from './ElectronBrowserHost';

const { browser, listeners } = vi.hoisted(() => ({
  browser: {
    attachTab: vi.fn(),
    navigate: vi.fn().mockResolvedValue(undefined),
    setDeviceEmulation: vi.fn().mockResolvedValue(undefined),
    selectTab: vi.fn(),
    detachTab: vi.fn().mockResolvedValue(undefined),
    answerPermission: vi.fn().mockResolvedValue(undefined),
    setSleepingTabs: vi.fn().mockResolvedValue(undefined),
  },
  listeners: new Map<string, (event: unknown) => void>(),
}));
vi.mock('$lib/platform/bridge', () => ({
  getElectronBridge: () => ({
    browser,
    listen(name: string, handler: (event: unknown) => void) {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    },
  }),
}));
vi.mock('$lib/stores/botBrowser', () => ({ isBotPartition: () => false }));
vi.mock('$lib/stores/previewConsole', () => ({ pushConsoleLog: vi.fn() }));
vi.mock('$lib/stores/settings', () => ({ showAgentBrowserCursor: false }));
vi.mock('$lib/react/useStore', () => ({ useStore: () => false }));
vi.mock('./AgentBrowserCursor', () => ({ AgentBrowserCursor: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('CSS', { escape: (id: string) => id });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([true, false])('only retries an idle blank guest (isLoading=%s)', async (isLoading) => {
  const url = 'https://example.com/link';
  browser.attachTab.mockResolvedValueOnce({ url: 'about:blank', isLoading });
  const { container, unmount } = render(
    <ElectronBrowserHost tabs={[{ id: 'link', url }]} activeTabId="link"
      deviceMode={false} inspectMode={false} pageTheme="light"
      viewportSize={{ width: 900, height: 600 }} />,
  );
  const guest = container.querySelector('webview')!;
  expect(guest.getAttribute('src')).toBe(url);
  Object.assign(guest, { getWebContentsId: () => 42 });
  await act(async () => {
    guest.dispatchEvent(new Event('did-attach'));
    guest.dispatchEvent(new Event('dom-ready'));
  });
  unmount();
  expect(browser.attachTab).toHaveBeenCalledTimes(1);
  expect(browser.navigate).toHaveBeenCalledTimes(isLoading ? 0 : 1);
});

it.each([
  ['about:blank', true],
  ['https://example.com/redirected', false],
] as const)('ignores a stale blank attach reply when guest is at %s (loading=%s)', async (url, loading) => {
  browser.attachTab.mockResolvedValueOnce({ url: 'about:blank', isLoading: false });
  const { container, unmount } = render(
    <ElectronBrowserHost tabs={[{ id: 'link', url: 'https://example.com/start' }]} activeTabId="link"
      deviceMode={false} inspectMode={false} pageTheme="light"
      viewportSize={{ width: 900, height: 600 }} />,
  );
  const guest = container.querySelector('webview')!;
  Object.assign(guest, { getWebContentsId: () => 42, getURL: () => url, isLoading: () => loading });
  await act(async () => { guest.dispatchEvent(new Event('did-attach')); });
  unmount();
  expect(browser.attachTab).toHaveBeenCalledTimes(1);
  expect(browser.navigate).not.toHaveBeenCalled();
});

it('only handles links from this host while allowing requests without a source', () => {
  const open = vi.fn();
  const url = 'https://example.com/link';
  const { unmount } = render(
    <ElectronBrowserHost tabs={[{ id: 'mine', url }]} activeTabId="mine"
      onNewTabRequested={open} deviceMode={false} inspectMode={false} pageTheme="light"
      viewportSize={{ width: 900, height: 600 }} />,
  );
  const request = listeners.get('browser:new-tab-requested')!;
  request({ sourceTabId: 'other', url });
  request({ sourceTabId: 'mine', url });
  request({ url, agentName: 'agent' });
  unmount();
  expect(open.mock.calls).toEqual([[url, undefined, undefined], [url, undefined, 'agent']]);
});

it.each(['aborted', 'superseded'])('does not restart navigation before attachment when %s', async (reason) => {
  const host = (url: string) => (
    <ElectronBrowserHost tabs={[{ id: 'link', url }]} activeTabId="link"
      deviceMode={false} inspectMode={false} pageTheme="light"
      viewportSize={{ width: 900, height: 600 }} />
  );
  const { container, rerender, unmount } = render(host('https://example.com/'));
  const guest = container.querySelector('webview')!;
  const loadURL = vi.fn().mockResolvedValue(undefined)
    .mockRejectedValueOnce({ code: reason === 'aborted' ? 'ERR_ABORTED' : 'ERR_FAILED' });
  Object.assign(guest, { loadURL });
  const write = vi.spyOn(guest, 'setAttribute');
  rerender(host('https://example.com/first'));
  if (reason === 'superseded') rerender(host('https://example.com/next'));
  await act(async () => {});
  unmount();
  expect(loadURL).toHaveBeenCalledWith('https://example.com/first');
  expect(write).not.toHaveBeenCalledWith('src', 'https://example.com/first');
});

it('keeps the last visible bot viewport while the dock is hidden', () => {
  let resize!: (entries: { contentRect: { width: number; height: number } }[]) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: typeof resize) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  const { container, unmount } = render(
    <div className="bot-browser-dock">
      <ElectronBrowserHost scope="bot" tabs={[{ id: 'bot', url: 'https://example.com/' }]}
        activeTabId="bot" deviceMode={false} inspectMode={false} pageTheme="light"
        viewportSize={{ width: 1280, height: 800 }} />
    </div>,
  );
  const page = container.querySelector<HTMLElement>('.electron-browser-webview')!;
  resize([{ contentRect: { width: 612, height: 700 } }]);
  container.firstElementChild!.classList.add('is-hidden');
  resize([{ contentRect: { width: 320, height: 400 } }]);
  expect(page.style.getPropertyValue('--last-page-width')).toBe('612px');
  expect(page.style.getPropertyValue('--last-page-height')).toBe('700px');
  container.firstElementChild!.classList.remove('is-hidden');
  resize([{ contentRect: { width: 530, height: 600 } }]);
  expect(page.style.getPropertyValue('--last-page-width')).toBe('530px');
  unmount();
});

it('assigns storage profiles before navigation and keeps bot routing separate', () => {
  const profile = 'persist:spacron-profile-' + crypto.randomUUID();
  const { container, unmount } = render(
    <ElectronBrowserHost
      tabs={[{ id: 'work', partition: profile, url: 'https://example.com/' },
        { id: 'chat', partition: 'spacron-chat-1', url: 'https://example.com/', agentAskedAt: Date.now() }]}
      activeTabId="work" deviceMode={false} inspectMode={false} pageTheme="light"
      viewportSize={{ width: 900, height: 600 }}
    />,
  );
  expect(container.querySelector('[data-tab-id="work"]')?.getAttribute('partition')).toBe(profile);
  expect(container.querySelector('[data-tab-id="chat"]')?.getAttribute('partition')).toBe('persist:spacron-browser');
  unmount();
});

it('parks the same guest through a partial project restore and releases it on close', () => {
  const navigate = vi.fn();
  const host = (projectId: string, tab = projectId, switching = false, open = ['a', 'b']) => (
    <ElectronBrowserHost
      projectId={projectId} openProjects={open} switchingProject={switching}
      tabs={[{ id: tab, url: 'https://example.com/' + tab }]} activeTabId={tab}
      onTabNavigated={navigate} deviceMode={false} inspectMode={false} pageTheme="light"
      viewportSize={{ width: 900, height: 600 }}
    />
  );
  const { container, rerender, unmount } = render(host('a'));
  const guest = container.querySelector<HTMLElement>('webview')!;
  expect(guest).toBeTruthy();
  rerender(host('b', 'a', true));
  rerender(host('b'));
  expect(container.querySelectorAll('webview')).toHaveLength(2);
  expect(guest.style.visibility).toBe('hidden');
  expect(browser.setSleepingTabs).toHaveBeenLastCalledWith([], ['a']);
  act(() => listeners.get('browser:tab-updated')?.({ id: 'a', url: 'https://example.com/next' }));
  expect(navigate).not.toHaveBeenCalled();
  rerender(host('a'));
  expect(container.querySelector('webview')).toBe(guest);
  expect(guest.style.visibility).toBe('visible');
  expect(navigate).toHaveBeenCalledWith('a', 'https://example.com/next', undefined);
  expect(browser.detachTab).not.toHaveBeenCalled();
  rerender(host('b', 'b', false, ['b']));
  expect(guest.isConnected).toBe(false);
  expect(browser.detachTab).toHaveBeenCalledWith('a');
  unmount();
});

it('shares the sleep budget across projects and keeps busy pages alive', () => {
  vi.useFakeTimers();
  const projects = ['a', 'b', 'c', 'd', 'e', 'f'];
  const host = (id: string) => (
    <ElectronBrowserHost projectId={id} openProjects={projects}
      tabs={[{ id, url: 'https://example.com/' + id }]} activeTabId={id}
      deviceMode={false} inspectMode={false} pageTheme="light"
      viewportSize={{ width: 900, height: 600 }}
    />
  );
  const { container, rerender, unmount } = render(host('a'));
  act(() => listeners.get('browser:tab-updated')?.({ id: 'a', ownerAgent: { sessionId: 'agent' } }));
  for (const id of projects.slice(1)) {
    vi.advanceTimersByTime(60_000);
    rerender(host(id));
  }
  expect(container.querySelector('[data-tab-id="a"]')).toBeTruthy();
  expect(container.querySelector('[data-tab-id="b"]')).toBeNull();
  expect(browser.setSleepingTabs).toHaveBeenLastCalledWith(
    [expect.objectContaining({ id: 'b', projectId: 'b' })], ['a', 'b', 'c', 'd', 'e'],
  );
  unmount();
});

it('asks about site permissions on the page that wants them', () => {
  const view = (active: string) => (
    <ElectronBrowserHost tabs={[{ id: 'a', url: 'https://a.example/' }, { id: 'b', url: 'https://b.example/' }]}
      activeTabId={active} deviceMode={false} inspectMode={false} pageTheme="light"
      viewportSize={{ width: 900, height: 600 }} />
  );
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
  const { queryByRole, getByRole, rerender, unmount } = render(view('a'));
  act(() => listeners.get('browser:permission-requested')!(
    { id: 'p1', tabId: 'b', origin: 'https://b.example', kinds: ['microphone', 'camera'] }));
  expect(queryByRole('dialog')).toBeNull();
  rerender(view('b'));
  expect(getByRole('dialog', { name: 'b.example wants to' }).textContent).toContain('Use your microphoneUse your camera');
  // A click that was already on its way when the question appeared.
  fireEvent.click(getByRole('button', { name: 'Allow' }));
  expect(browser.answerPermission).not.toHaveBeenCalled();
  now.mockReturnValue(2000);
  fireEvent.click(getByRole('button', { name: 'Allow' }));
  expect(browser.answerPermission).toHaveBeenCalledWith('p1', 'allow');
  act(() => listeners.get('browser:permission-closed')!({ id: 'p1' }));
  expect(queryByRole('dialog')).toBeNull();
  now.mockRestore();
  unmount();
});
