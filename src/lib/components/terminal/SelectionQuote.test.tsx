// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SelectionQuote } from './TerminalChatRich';

let host: HTMLElement;
let text: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => { run(); return 0; });
  Range.prototype.getBoundingClientRect = () => ({ left: 20, top: 80, width: 60 }) as DOMRect;
  text = document.body.appendChild(document.createElement('div'));
  text.textContent = 'chosen words';
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function select() {
  act(() => {
    window.getSelection()!.selectAllChildren(text);
    text.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(label));

describe('SelectionQuote', () => {
  it('asks about the selected text in a side chat', () => {
    const onQuote = vi.fn();
    const onAsk = vi.fn();
    act(() => root.render(<SelectionQuote container={text} onQuote={onQuote} onAsk={onAsk} />));
    select();
    expect(button('Add to chat')).toBeTruthy();
    act(() => button('Ask in side chat')!.click());
    // Focusing the box clears the page selection; the box stays.
    act(() => { window.getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')); });
    const input = host.querySelector('input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'why this?');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => host.querySelector('form')!.requestSubmit());
    expect(onAsk).toHaveBeenCalledWith('chosen words', 'why this?');
    expect(onQuote).not.toHaveBeenCalled();
    expect(host.querySelector('form')).toBeNull();
  });

  it('offers only Add to chat where side chats are not available', () => {
    act(() => root.render(<SelectionQuote container={text} onQuote={vi.fn()} />));
    select();
    expect(button('Add to chat')).toBeTruthy();
    expect(button('Ask in side chat')).toBeUndefined();
  });
});
