import { describe, expect, it } from 'vitest';
import { serverChatNote, serverStatusLabel } from './serverControl';

describe('serverChatNote', () => {
  it('stays quiet when the phone is in control', () => {
    expect(serverChatNote({ on: true }, false)).toBeNull();
    expect(serverStatusLabel({ on: true })).toBe('Online via server');
  });
  it('says why messages wait', () => {
    expect(serverChatNote(undefined, false)).toMatch(/computer is off/);
    expect(serverChatNote({ on: false, blocked: true }, true)).toMatch(/Tailscale/);
    expect(serverChatNote({ on: true }, false, 'No agent is running.')).toBe('No agent is running.');
  });
  it('points at the computer for answers the phone cannot give', () => {
    expect(serverChatNote({ on: true }, true)).toMatch(/only be given on your computer/);
    expect(serverChatNote({ on: false }, true)).toMatch(/turn on control/);
  });
});
