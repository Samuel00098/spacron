import { describe, expect, it } from 'vitest';
import { botIds, botPrompt, botToken } from './bot-links';

const makeBot = (id: string, name: string, instructions = 'Help out') => ({ id, name, instructions });

describe('bot-links', () => {
  it('builds readable tokens and resolves both @[Bot: Name] and spacron-bot:// links', () => {
    const scout = makeBot('bot_scout_1', 'Scout');
    const token = botToken(scout, [scout]);
    expect(token).toBe('@[Bot: Scout]');
    expect(botIds(`Ask ${token} and spacron-bot://bot_scout_1`, [scout])).toEqual(['bot_scout_1']);
  });

  it('disambiguates duplicate bot names with an id suffix', () => {
    const twins = [makeBot('bot_aaaaaa', 'Reviewer'), makeBot('bot_bbbbbb', 'Reviewer')];
    const tokens = twins.map((b) => botToken(b, twins));
    expect(tokens[0]).not.toBe(tokens[1]);
    expect(botIds(tokens.join(' '), twins)).toEqual(['bot_aaaaaa', 'bot_bbbbbb']);
  });

  it('wraps referenced bot chat excerpts as quoted context', async () => {
    const scout = makeBot('bot_scout_2', 'Release Scout', 'Track release notes');
    const out = await botPrompt(
      'Compare with @[Bot: Release Scout]',
      [scout],
      async () => [{ message: 'Any blockers?', reply: 'Two regressions in checkout.' }],
    );
    expect(out).toContain('Release Scout');
    expect(out).toContain('spacron-bot://bot_scout_2');
    expect(out).toContain('Two regressions in checkout.');
  });

  it('rejects unknown bot links and slash commands', async () => {
    await expect(botPrompt('spacron-bot://missing', [], () => [])).rejects.toThrow();
    const scout = makeBot('bot_scout_3', 'Scout');
    await expect(botPrompt('/help spacron-bot://bot_scout_3', [scout], () => [])).rejects.toThrow();
  });
});
