// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

const copyMock = vi.hoisted(() => {
  if (typeof globalThis.localStorage === 'undefined' || typeof globalThis.localStorage.setItem !== 'function') {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
      },
    });
  }
  return vi.fn(async () => undefined);
});

vi.mock('$lib/utils/clipboard', () => ({
  copyTextToClipboard: copyMock,
}));

vi.mock('$lib/services/chat-highlight', () => ({
  highlightCodeElement: vi.fn(async () => undefined),
}));

import { Markdown } from './TerminalChatView';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, 'TerminalChatView.css'), 'utf8');

describe('Markdown code block copy button', () => {
  beforeEach(() => {
    copyMock.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('places the Copy button in a header bar outside the scrollable pre and copies exact code text', async () => {
    const command =
      'gh release delete v5.3.22 --repo Samuel00098/spacron-releases -y; git tag -f -a v5.3.22 -m "Release v5.3.22"; git push --force origin v5.3.22';
    const { container } = render(
      <Markdown
        text={`\`\`\`powershell\n${command}\n\`\`\``}
        onOpenImage={vi.fn()}
      />,
    );

    const wrap = container.querySelector('.terminal-chat-code');
    const bar = wrap?.querySelector('.terminal-chat-code-bar');
    const lang = bar?.querySelector('.terminal-chat-code-lang');
    const copyBtn = bar?.querySelector<HTMLButtonElement>('.terminal-chat-code-copy');
    const pre = wrap?.querySelector('pre');

    expect(wrap).toBeTruthy();
    expect(bar).toBeTruthy();
    expect(lang?.textContent).toBe('powershell');
    expect(copyBtn?.textContent).toBe('Copy');
    expect(pre).toBeTruthy();
    // Copy button must NOT live inside the horizontally scrolling <pre>
    expect(pre?.querySelector('.terminal-chat-code-copy')).toBeNull();

    fireEvent.click(copyBtn!);

    await waitFor(() => {
      expect(copyMock).toHaveBeenCalledWith(`${command}\n`);
      expect(copyBtn?.textContent).toBe('Copied');
      expect(copyBtn?.classList.contains('copied')).toBe(true);
    });
  });

  it('keeps the Copy button always visible and outside absolute positioning in CSS', () => {
    const copyRule = css.match(/\.terminal-chat-code-copy\s*\{[^}]*\}/)?.[0] ?? '';
    expect(copyRule).not.toMatch(/position:\s*absolute/);
    expect(copyRule).not.toMatch(/opacity:\s*0/);
    expect(css).toMatch(/\.terminal-chat-code\s*\{[^}]*overflow:\s*hidden/);
    expect(css).toMatch(/\.terminal-chat-md\s+\.terminal-chat-code\s*>\s*pre\s*\{[^}]*margin:\s*0/);
  });
});
