// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { ChatItem, ChatScroller, TurnHeader } from './ChatThread';

const scrollTo = vi.fn();
beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.scrollTo = scrollTo as typeof Element.prototype.scrollTo;
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 1000 });
});
afterEach(cleanup);

function Thread() {
  const [open, setOpen] = useState(false);
  return (
    <ChatScroller handle={{ current: null }} viewportRef={() => {}} contentRef={() => {}} onAway={() => {}} hold={false} structured unread={0}>
      <ChatItem rowId="turn"><TurnHeader startedAt={0} endedAt={5000} live={false} foldable open={open} onToggle={() => setOpen(!open)} /></ChatItem>
      {open && <ChatItem rowId="step">Step</ChatItem>}
      <ChatItem rowId="answer">Answer</ChatItem>
    </ChatScroller>
  );
}

it('stays where it is when a turn is opened at the end of the chat', () => {
  const { getByRole, getByText } = render(<Thread />);
  expect(scrollTo).toHaveBeenCalled();
  scrollTo.mockClear();
  fireEvent.click(getByRole('button', { name: /Worked for/ }));
  getByText('Step');
  expect(scrollTo).not.toHaveBeenCalled();
});

it('brings a chat back to the row it was left at, and to the end if it was left there', () => {
  const chat = (id: string) => (
    <ChatScroller key={id} placeKey={id} handle={{ current: null }} viewportRef={() => {}} contentRef={() => {}} onAway={() => {}} hold={false} structured unread={0}>
      <ChatItem rowId="first">First</ChatItem>
      <ChatItem rowId="second">Second</ChatItem>
      <ChatItem rowId="third">Third</ChatItem>
    </ChatScroller>
  );
  const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  // Three 300px rows, scrolled by however far the viewport is.
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const index = ['first', 'second', 'third'].indexOf(this.dataset.messageId ?? '');
    const top = index < 0 ? 0 : index * 300 - (this.closest('.terminal-chat-scroll')?.scrollTop ?? 0);
    return { top, bottom: top + 300, height: 300, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  try {
    const view = render(chat('a'));
    const scrollBy = (top: number) => {
      const viewport = view.container.querySelector('.terminal-chat-scroll')!;
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event('scroll'));
    };
    scrollBy(350);
    view.rerender(chat('b'));
    scrollBy(600);
    scrollTo.mockClear();
    view.rerender(chat('a'));
    expect(scrollTo.mock.lastCall?.[0]).toMatchObject({ top: 350 });
    scrollTo.mockClear();
    view.rerender(chat('b'));
    expect(scrollTo.mock.lastCall?.[0]).toMatchObject({ top: 600 });
  } finally {
    height.mockRestore();
    rect.mockRestore();
  }
});
