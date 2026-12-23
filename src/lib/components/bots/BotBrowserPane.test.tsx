// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openBotBrowserTab, resetBotBrowserState } from '$lib/stores/botBrowser';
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

  it('renders PanelSnow inside the browser surface only while visible', () => {
    const { container, rerender } = render(<BotBrowserPane visible={false} />);
    expect(container.querySelector('.bot-browser-surface > .panel-snow')).toBeNull();

    rerender(<BotBrowserPane visible />);
    expect(container.querySelector('.bot-browser-surface > .panel-snow')).not.toBeNull();
  });
});
