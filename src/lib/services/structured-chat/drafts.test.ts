import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => {
  const data = new Map<string, string>();
  const launch = new Map<string, string>();
  const over = (map: Map<string, string>) => ({
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  });
  (globalThis as unknown as { window: unknown }).window = { localStorage: over(data), sessionStorage: over(launch) };
  return { data, launch };
});

import {
  chatDraftKey, clearChatDraft, normalizeDraft, readChatDraft, rememberInflightSend, takeInflightSend, writeChatDraft,
} from './drafts';

describe('chat drafts', () => {
  beforeEach(() => { store.data.clear(); store.launch.clear(); });

  it('keeps text and attachment paths, and drops an empty draft', () => {
    expect(normalizeDraft({ text: '   ', attachments: [] })).toBeNull();
    expect(normalizeDraft({ text: 'hi', attachments: [{ path: 'C:/tmp/a.png', name: 'a.png' }] }))
      .toEqual({ text: 'hi', attachments: [{ path: 'C:/tmp/a.png', name: 'a.png' }] });
  });

  it('round-trips a draft and removes the key once it is empty', () => {
    const attachments = [
      { path: '/tmp/pasted.png', name: 'pasted.png' },
      { path: '/work/feature brief.md', name: 'feature brief.md', reference: true as const },
    ];
    writeChatDraft('ss_7', { text: 'half a thought', attachments });
    expect(store.data.get(chatDraftKey('ss_7'))).toContain('pasted.png');
    expect(readChatDraft('ss_7')).toEqual({ text: 'half a thought', attachments });

    writeChatDraft('ss_7', { text: '', attachments: [] });
    expect(store.data.has(chatDraftKey('ss_7'))).toBe(false);
    expect(readChatDraft('ss_7')).toBeNull();

    clearChatDraft('ss_7');
    expect(readChatDraft('ss_7')).toBeNull();
  });

  it('ignores damaged storage instead of throwing', () => {
    store.data.set(chatDraftKey('ss_9'), '{not json');
    expect(readChatDraft('ss_9')).toBeNull();
    store.data.set(chatDraftKey('ss_10'), JSON.stringify({ text: 5 }));
    expect(readChatDraft('ss_10')).toBeNull();
  });

  it('keeps a numbered terminal only for this launch, and a chat for good', () => {
    writeChatDraft(1, { text: 'typed in a terminal', attachments: [] });
    writeChatDraft('ss_a', { text: 'typed in a chat', attachments: [] });
    rememberInflightSend(1, 'sent from a terminal');
    rememberInflightSend('ss_a', 'sent from a chat');
    expect(readChatDraft(1)?.text).toBe('typed in a terminal');
    store.launch.clear(); // the app was closed; terminal 1 is a different one now
    expect(readChatDraft(1)).toBeNull();
    expect(takeInflightSend(1)).toBeNull();
    expect(readChatDraft('ss_a')?.text).toBe('typed in a chat');
    expect(takeInflightSend('ss_a')?.text).toBe('sent from a chat');
    expect(takeInflightSend('ss_a')).toBeNull();
  });

  it('caps what it keeps', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ path: `/tmp/${i}.png`, name: `${i}.png` }));
    expect(normalizeDraft({ text: '', attachments: many })?.attachments).toHaveLength(12);
    expect(normalizeDraft({ text: 'x'.repeat(70_000), attachments: [] })?.text).toHaveLength(60_000);
  });
});
