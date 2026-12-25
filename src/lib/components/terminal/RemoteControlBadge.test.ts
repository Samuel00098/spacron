import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/services/structured-chat/codex-session', () => ({ codexPairingCode: vi.fn() }));

import { agentRemoteControl } from '$lib/stores/settings';
import { detectedCliPermissions } from '$lib/stores/acpRegistry';
import RemoteControlBadge, { PhoneSwitchButton } from './RemoteControlBadge';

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

describe('use from phone button', () => {
  // The Chats screen has its own hosts of the chat view; they once lacked it.
  it.each(['../workspace/StandaloneChatPanel.tsx', '../workspace/ProjectListChatPanel.tsx', './TerminalPane.tsx'])('is offered by %s', (host) => {
    const source = readFileSync(new URL(host, import.meta.url), 'utf8');
    expect(source.slice(source.indexOf('<TerminalChatView'))).toMatch(/onOpenTerminal=\{/);
  });

  const phone = (agent: string) => renderToStaticMarkup(createElement(PhoneSwitchButton, { agent, onSwitch: () => {} }));

  it('shows for Antigravity unless its CLI is known to lack remote control', () => {
    // The scan missed it once, which hid the button.
    detectedCliPermissions.set({});
    expect(phone('antigravity')).toContain('Use from phone');
    detectedCliPermissions.set({ agy: { fullAccessFlag: null, approvalModes: false, remoteFlag: null } });
    expect(phone('antigravity')).toBe('');
    detectedCliPermissions.set({ agy: { fullAccessFlag: null, approvalModes: false, remoteFlag: '--remote-control' } });
    expect(phone('antigravity')).toContain('Use from phone');
  });

  it('follows the remote control setting and skips other agents', () => {
    detectedCliPermissions.set({ agy: { fullAccessFlag: null, approvalModes: false, remoteFlag: '--remote-control' } });
    expect(phone('codex')).toContain('Use from phone');
    expect(phone('claude')).toBe('');
    agentRemoteControl.set({ agy: false, codex: false });
    expect(phone('antigravity')).toBe('');
    expect(phone('codex')).toBe('');
    agentRemoteControl.set({});
  });
});
