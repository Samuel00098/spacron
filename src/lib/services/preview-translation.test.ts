import { describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { readTranslationResponse, translatePreviewTexts } from './preview-translation';

describe('Preview translation', () => {
  it('validates the model response before letting Preview apply it', () => {
    expect(readTranslationResponse('```json\n["Hello"]\n```', 1)).toEqual(['Hello']);
    for (const response of ['[]', '[null]', '[""]', 'invalid']) {
      expect(() => readTranslationResponse(response, 1)).toThrow(/agent returned/);
    }
  });

  it('sends repeated text once and maps translations back in page order', async () => {
    invoke.mockResolvedValueOnce('["Hello","Exit"]');
    await expect(translatePreviewTexts(['Bonjour', 'Sortie', 'Bonjour'], 'English', { command: 'claude', model: 'haiku' }, new AbortController().signal))
      .resolves.toEqual(['Hello', 'Exit', 'Hello']);
    const [command, args] = invoke.mock.lastCall!;
    expect(command).toBe('agent_cli_generate_commit_message');
    expect(args).toMatchObject({ agent: 'claude', model: 'haiku', noTools: true });
    expect(args.prompt).toContain(JSON.stringify({ targetLanguage: 'English', texts: ['Bonjour', 'Sortie'] }));
  });
});
