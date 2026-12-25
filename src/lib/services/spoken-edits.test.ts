import { describe, expect, it } from 'vitest';
import { applyBacktrack, applySpokenList } from './spoken-edits';
import { refineVoiceTranscript } from './voice-input';

describe('applyBacktrack', () => {
  it('replaces the corrected words', () => {
    expect(applyBacktrack('meet me at 2, actually 3')).toBe('meet me at 3');
    expect(applyBacktrack('send it to John, I mean Mary.')).toBe('send it to Mary.');
    expect(applyBacktrack('call Tom no wait Sam')).toBe('call Sam');
  });
  it('scratch that drops the clause', () => {
    expect(applyBacktrack('Good morning. Buy milk scratch that')).toBe('Good morning.');
    expect(applyBacktrack('buy milk, scratch that, buy eggs')).toBe('buy eggs');
  });
  it('leaves ordinary English alone', () => {
    for (const t of ['that is actually fine', 'I mean it', 'it was actually quite good, really']) {
      expect(applyBacktrack(t)).toBe(t);
    }
  });
});

describe('applySpokenList', () => {
  it('numbers an ordinal run', () => {
    expect(applySpokenList('Groceries. First milk, second eggs, third bread')).toBe('Groceries.\n1. Milk\n2. Eggs\n3. Bread');
  });
  it('needs at least two items in order', () => {
    expect(applySpokenList('First of all, hello')).toBe('First of all, hello');
    expect(applySpokenList('first milk third eggs')).toBe('first milk third eggs');
  });
});

describe('refineVoiceTranscript spokenEdits', () => {
  it('is off unless asked', () => {
    expect(refineVoiceTranscript('buy milk scratch that')).toBe('buy milk scratch that');
  });
  it('applies in prose', () => {
    expect(refineVoiceTranscript('at 2, actually 3', { spokenEdits: true })).toBe('at 3');
  });
});

describe('verbal padding', () => {
  const prose = (text: string) => refineVoiceTranscript(text, { allowNewLines: true, spokenEdits: true });

  it('drops comma-marked padding and stammers', () => {
    expect(prose('You know, the the build is, like, broken, you know.')).toBe('the build is broken.');
    expect(prose('we should, you know, fix it')).toBe('we should, fix it');
  });

  it('leaves the same words alone when they carry meaning', () => {
    for (const text of ['do you know why it had had errors', 'it looks like a bug', 'you know that that works', 'I mean it']) {
      expect(prose(text)).toBe(text);
    }
  });
});
