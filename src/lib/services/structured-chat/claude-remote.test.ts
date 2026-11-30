import { describe, expect, it } from 'vitest';
import { remoteControlWanted, remoteUserText } from './claude-remote';

const frame = (patch: Record<string, unknown> = {}) => ({
  type: 'user', isReplay: true, uuid: 'phone-1', message: { role: 'user', content: [{ type: 'text', text: 'run the tests' }] }, ...patch,
});

describe('Claude remote control', () => {
  it('is on unless switched off', () => {
    expect(remoteControlWanted('claude', {})).toBe(true);
    expect(remoteControlWanted('claude', { claude: false })).toBe(false);
  });

  it('shows a message typed on another device once, and never our own', () => {
    expect(remoteUserText(frame(), new Set())).toEqual({ id: 'phone-1', text: 'run the tests' });
    expect(remoteUserText(frame(), new Set(['phone-1']))).toBeNull();
    expect(remoteUserText(frame({ isReplay: false }), new Set())).toBeNull();
    expect(remoteUserText(frame({ isSynthetic: true }), new Set())).toBeNull();
    expect(remoteUserText(frame({ message: { content: '<command-name>/cost</command-name>' } }), new Set())).toBeNull();
    expect(remoteUserText(frame({ message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } }), new Set())).toBeNull();
  });
});
