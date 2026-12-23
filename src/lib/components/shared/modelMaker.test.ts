import { expect, it } from 'vitest';
import { modelMaker } from './providerBrands';

it.each([
  ['claude-opus-5-6', 'anthropic'], ['gemini-4-neon', 'google'], ['openai/gpt-5.4', 'openai'], ['o3', 'openai'],
  ['deepseek-v4', 'deepseek'], ['grok-5', 'xai'], ['', null], ['big-pickle', null],
])('%s is made by %s', (model, maker) => expect(modelMaker(model)).toBe(maker));
