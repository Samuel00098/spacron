// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import { botBrowserTabs, openBotBrowserTab, resetBotBrowserState, updateBotBrowserTabNav } from '$lib/stores/botBrowser';
import { browsingHistory, recordHistoryVisit } from '$lib/stores/previewHistory';
import BotBrowserPane from './BotBrowserPane';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

vi.mock('$lib/components/preview/ElectronBrowserHost', () => ({
  default: () => <div data-testid="electron-browser-host" />,
}));

vi.mock('$lib/react/useAgentBrowserAddress', () => ({
  useAgentBrowserAddress: () => null,
}));

vi.mock('$lib/stores/theme', () => ({
  activeTheme: { subscribe: (fn: (v: { type: 'dark' }) => void) => { fn({ type: 'dark' }); return () => {}; } },
}));

describe('BotBrowserPane', () => {
  beforeEach(() => {
    resetBotBrowserState();
    openBotBrowserTab('https://example.com', {
      partition: 'spacron-bot-test',
      botName: 'Research Bot',
    });
  });

  afterEach(cleanup);

  it('opens the current redirected page externally only on request and leaves the bot tab intact', () => {
    const view = render(<BotBrowserPane visible />);
    const id = get(botBrowserTabs)[0].id;
    const url = 'https://destination.example/article?ref=link';
    act(() => updateBotBrowserTabNav(id, url));
    fireEvent.change(view.getByLabelText('Bot browser address'), { target: { value: 'not submitted' } });
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(view.getByLabelText('Open in system browser'));
    expect(invoke).toHaveBeenCalledWith('preview_open_in_browser', { url });
    expect(get(botBrowserTabs)).toMatchObject([{ id, url, navNonce: 0 }]);
    fireEvent.click(view.getByLabelText('New bot browser tab'));
    expect(view.queryByLabelText('Open in system browser')).toBeNull();
  });

  it('offers visited sites on a new tab and opens one in that tab', () => {
    browsingHistory.set([]);
    recordHistoryVisit('https://mine.example/page', 'Mine');
    recordHistoryVisit('https://private.example/', 'Other profile', 'persist:spacron-profile-x');
    const view = render(<BotBrowserPane visible />);
    expect(view.queryByLabelText('Most visited sites')).toBeNull();
    fireEvent.click(view.getByLabelText('New bot browser tab'));
    expect(view.queryByText('private.example')).toBeNull();
    fireEvent.click(view.getByText('mine.example'));
    expect(get(botBrowserTabs)[1].url).toBe('https://mine.example/');
    expect(view.queryByLabelText('Most visited sites')).toBeNull();
  });

  it('adds a tab in the same bot session and switches back', () => {
    const view = render(<BotBrowserPane visible />);
    fireEvent.click(view.getByLabelText('New bot browser tab'));
    expect(get(botBrowserTabs)[1]).toMatchObject({
      partition: 'spacron-bot-test', botName: 'Research Bot', url: 'about:blank',
    });
    expect(document.activeElement).toBe(view.getByLabelText('Bot browser address'));
    const tabs = view.getAllByRole('tab');
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    fireEvent.click(tabs[0]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    fireEvent.click(view.getAllByTitle('Close tab')[1]);
    expect(view.getAllByRole('tab')).toHaveLength(1);
  });

  it('renders PanelSnow inside the browser surface only while visible', () => {
    const { container, rerender } = render(<BotBrowserPane visible={false} />);
    expect(container.querySelector('.bot-browser-surface > .panel-snow')).toBeNull();

    rerender(<BotBrowserPane visible />);
    expect(container.querySelector('.bot-browser-surface > .panel-snow')).not.toBeNull();
  });
});
