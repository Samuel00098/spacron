import { it, expect } from 'vitest';
import { readBotProfile } from './importBot';

it('imports profile text without inheriting capabilities', () => {
  expect(readBotProfile(JSON.stringify({ data: { name: 'Reviewer', system_prompt: 'Review', personality: 'Kind',
    conversation_starters: ['Hi', 1], access: 'full', browser: true, schedule: 'daily', agent: 'unknown' } }), 'x.json'))
    .toEqual({ name: 'Reviewer', instructions: 'Review', soul: 'Kind', starters: ['Hi'] });
});
it('accepts markdown and rejects missing jobs', () => {
  expect(readBotProfile(' Review ', 'Helper.md')).toMatchObject({ name: 'Helper', instructions: 'Review' });
  expect(() => readBotProfile('{}', 'x.json')).toThrow();
  expect(() => readBotProfile(' ', 'x.txt')).toThrow();
});
