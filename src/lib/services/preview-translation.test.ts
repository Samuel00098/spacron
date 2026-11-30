import { describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { readTranslationResponse, translatePreviewTexts } from './preview-translation';

describe('Preview translation', () => {
  it('validates the model response before letting Preview apply it', () => {
    expect(readTranslationResponse('```json\n["Hello"]\n```', 1)).toEqual(['Hello']);
    for (const response of ['[]', '[null]', '[""]', 'invalid']) {
      expect(() => readTranslationResponse(response, 1)).toThrow(/translation provider/);
    }
  });

  it('sends repeated text once and maps translations back in page order', async () => {
    invoke.mockResolvedValueOnce({ text: '["Hello","Exit"]' });
    await expect(translatePreviewTexts(['Bonjour', 'Sortie', 'Bonjour'], 'English', 'openai', new AbortController().signal))
      .resolves.toEqual(['Hello', 'Exit', 'Hello']);
    const [command, { request }] = invoke.mock.lastCall!;
    expect(command).toBe('ai_agent_turn');
    expect(request.tools).toEqual([]);
    expect(JSON.parse(request.userText)).toEqual({ targetLanguage: 'English', texts: ['Bonjour', 'Sortie'] });
  });
});
