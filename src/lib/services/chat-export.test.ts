// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type { TerminalChatItem } from '$lib/services/terminal-chat';

const invoke = vi.hoisted(() => vi.fn(async () => 'C:/Documents/x.html'));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
import { chatExportFilename, chatToHtml, chatToMarkdown, exportChat } from './chat-export';

const KEY = `sk-ant-${'a1'.repeat(20)}`;
const item = (kind: TerminalChatItem['kind'], text: string, more: Partial<TerminalChatItem> = {}): TerminalChatItem => ({ id: text, kind, text, ...more });
const input = {
  agentName: 'Claude', root: 'C:\\Users\\someone\\my-app', now: new Date(2026, 11, 24, 10, 0),
  items: [
    item('user', `[Image #1] Use <b>${KEY}</b>`, { images: ['data:image/png;base64,AA'] }),
    item('reasoning', 'private thought'),
    item('tool', 'ls', { toolOutput: 'secret output' }),
    item('assistant', '**Done**\n\n::spacron-visual{file="a.html" title="Costs"}\n\n![x](https://example.com/p.png)<script>alert(1)</script>'),
  ],
};

it('writes what was said, without keys, reasoning, tool output or the full path', () => {
  for (const text of [chatToMarkdown(input), chatToHtml(input)]) {
    expect(text).toContain('[ANTHROPIC_API_KEY removed]');
    expect(text).toContain('Chart: Costs');
    expect(text).toContain('Project: my-app');
    for (const hidden of [KEY, 'private thought', 'secret output', 'someone', '[Image #1]']) expect(text).not.toContain(hidden);
  }
});

it('makes a page that runs nothing and loads nothing', () => {
  const html = chatToHtml(input);
  expect(html).toContain('<strong>Done</strong>');
  expect(html).toContain('&lt;b&gt;');
  expect(html).not.toContain('<script');
  expect(html).toContain("default-src 'none'");
});

it('says when the oldest messages are missing', () => {
  expect(chatToMarkdown(input)).not.toContain('oldest messages');
  expect(chatToMarkdown({ ...input, truncated: true })).toContain('oldest messages');
});

it('saves to Documents under a plain name, and refuses an empty chat', async () => {
  expect(chatExportFilename(input, 'html')).toBe('Chat my-app Claude 2026-12-24.html');
  await exportChat(input, 'md');
  expect(invoke).toHaveBeenCalledWith('save_document_file', expect.objectContaining({ filename: 'Chat my-app Claude 2026-12-24.md' }));
  await expect(exportChat({ ...input, items: [] }, 'md')).rejects.toThrow('no messages');
});
