// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from '$lib/stores/storeCompat';
import { botBrowserTabs, openBotBrowserTab, resetBotBrowserState } from '$lib/stores/botBrowser';
import BotBrowserPane from './BotBrowserPane';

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
