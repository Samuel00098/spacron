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
