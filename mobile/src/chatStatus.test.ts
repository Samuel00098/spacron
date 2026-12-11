import { describe, expect, it } from 'vitest';
import { chatPhase, statusTone } from './chatStatus';

describe('chatPhase', () => {
  it('shows Idle when busy is false even if an older desktop reports Running or ready', () => {
    expect(chatPhase({ phase: 'Running', busy: false })).toBe('Idle');
    expect(chatPhase({ phase: 'ready', busy: false })).toBe('Idle');
    expect(chatPhase({ phase: 'detached', busy: false })).toBe('Idle');
    expect(chatPhase({ phase: 'closed', busy: false })).toBe('Idle');
  });

  it('shows Running only when actually running', () => {
    expect(chatPhase({ phase: 'Idle', busy: true })).toBe('Running');
    expect(chatPhase({ phase: 'Running', busy: true })).toBe('Running');
    expect(chatPhase({ phase: 'working' })).toBe('Running');
  });

  it('preserves Needs input and Failed states', () => {
    expect(chatPhase({ phase: 'Needs input', busy: false })).toBe('Needs input');
    expect(chatPhase({ phase: 'blocked', busy: true })).toBe('Needs input');
    expect(chatPhase({ phase: 'Failed', busy: false })).toBe('Failed');
  });

  it('maps tones accurately', () => {
    expect(statusTone('Idle')).toBe('idle');
    expect(statusTone('Running')).toBe('ok');
    expect(statusTone('Needs input')).toBe('warn');
    expect(statusTone('Failed')).toBe('bad');
  });
});
