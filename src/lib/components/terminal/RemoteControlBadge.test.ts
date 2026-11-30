import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/services/structured-chat/codex-session', () => ({ codexPairingCode: vi.fn() }));

import RemoteControlBadge from './RemoteControlBadge';

const render = (state: { remoteControl?: boolean; status: 'ready' | 'closed' }) =>
  renderToStaticMarkup(createElement(RemoteControlBadge, { agent: 'claude', sessionId: 1, state }));

describe('remote control badge', () => {
  it('shows only while remote control is on in a live chat', () => {
    expect(render({ remoteControl: true, status: 'ready' })).toContain('RC on');
    expect(render({ remoteControl: false, status: 'ready' })).toBe('');
    expect(render({ remoteControl: true, status: 'closed' })).toBe('');
  });

  // It was once added to a view nothing renders, so it never appeared.
  it('is part of the chat view the app actually uses', () => {
    expect(readFileSync(new URL('./TerminalChatView.tsx', import.meta.url), 'utf8')).toContain('<RemoteControlBadge');
  });
});
