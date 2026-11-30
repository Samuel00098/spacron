import { describe, expect, it } from 'vitest';
import { botChatReply, withSavedVisuals } from './botVisuals';

describe('visuals a bot saved', () => {
  it('puts them above the answer without repeating one it already places', () => {
    expect(withSavedVisuals('Done.', ['a.html'])).toBe('::spacron-visual{file="a.html"}\n\nDone.');
    const placed = 'See:\n::spacron-visual{file="a.html" title="A"}';
    expect(withSavedVisuals(placed, ['a.html'])).toBe(placed);
    expect(withSavedVisuals('Done.', ['../x.html', 'y.js'])).toBe('Done.');
    expect(withSavedVisuals('Done.', undefined)).toBe('Done.');
  });
});

describe('botChatReply', () => {
  it('prepends saved visuals for plain-text bot logs without a structured reply', () => {
    expect(botChatReply({
      text: 'I built an interactive chart.',
      visuals: ['monthly-budgets-comparison-4a9c.html'],
    })).toBe('::spacron-visual{file="monthly-budgets-comparison-4a9c.html"}\n\nI built an interactive chart.');
  });

  it('strips ANSI escapes from plain-text logs before prepending saved visuals', () => {
    expect(botChatReply({
      text: '\x1b[32mDone.\x1b[0m\r\nNext line.',
      visuals: ['chart-1.html'],
    })).toBe('::spacron-visual{file="chart-1.html"}\n\nDone.\nNext line.');
  });

  it('does not duplicate a visual already placed in plain-text log output', () => {
    const text = 'Here it is:\n::spacron-visual{file="chart-1.html" title="Chart"}';
    expect(botChatReply({ text, visuals: ['chart-1.html'] })).toBe(text);
  });

  it('uses structured reply when present and attaches saved visuals', () => {
    expect(botChatReply({
      text: '{"type":"item.completed"}',
      reply: 'Summary.',
      visuals: ['a.html'],
    })).toBe('::spacron-visual{file="a.html"}\n\nSummary.');
  });
});
