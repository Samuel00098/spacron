import { describe, expect, it } from 'vitest';
import { previewLimit, replacesEntry } from './preview-limits';
import { unlandedSends } from './terminal-chat';

describe('sites the preview cannot show', () => {
  it('names them, and leaves everything else alone', () => {
    expect(previewLimit('https://medium.com/vibe-coding/x')).toBe('Medium');
    expect(previewLimit('https://www.youtube.com/watch?v=1')).toBe('YouTube');
    expect(previewLimit('https://search.brave.com/go/v1#abc')).toBe("Brave's result link");
    expect(previewLimit('https://search.brave.com/search?q=a')).toBeNull();
    for (const fine of ['https://github.com/', 'https://www.youtube.com/embed/1', 'https://notx.com/', 'http://localhost:3000/', '/']) {
      expect(previewLimit(fine)).toBeNull();
    }
  });
});

describe('a sent message is shown once', () => {
  const send = (key: string, users = 0, seenBefore = 0) => ({ key, seenBefore, usersBefore: users });

  it('drops the sending copy as soon as a structured chat shows any new message', () => {
    expect(unlandedSends([send('hello')], [], true)).toHaveLength(1);
    // The agent stored it with different wording: still only one on screen.
    expect(unlandedSends([send('hello')], ['hello, with context added'], true)).toHaveLength(0);
  });

  it('keeps a second message until its own row arrives', () => {
    expect(unlandedSends([send('one'), send('two')], ['one'], true).map((p) => p.key)).toEqual(['two']);
  });

  it('still matches by text for a terminal chat', () => {
    expect(unlandedSends([send('hello')], ['something else'], false)).toHaveLength(1);
    expect(unlandedSends([send('hello')], ['hello'], false)).toHaveLength(0);
  });
});

describe('redirects in preview history', () => {
  const results = 'https://search.brave.com/search?q=a';

  it('keeps the search results when the replaced hop was never recorded', () => {
    expect(replacesEntry(results, true, 'https://search.brave.com/go/v1')).toBe(false);
  });

  it('replaces the hop when it was recorded, and a same-page replaceState', () => {
    expect(replacesEntry('https://search.brave.com/go/v1#abc', true, 'https://search.brave.com/go/v1')).toBe(true);
    expect(replacesEntry(results, true, undefined)).toBe(true);
    expect(replacesEntry(results, false, results)).toBe(false);
  });
});
