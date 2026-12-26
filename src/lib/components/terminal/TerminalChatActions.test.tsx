// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { MessageActions, markPointerMessage, clearPointerMessage } from './TerminalChatRich';

it.each(['Answer', ''])('keeps a timestamp in the hover row for %j', (text) => {
  const view = render(
    <div className="terminal-chat-view" onPointerMove={markPointerMessage} onPointerLeave={clearPointerMessage}>
      <div className="tcr-msg"><MessageActions text={text} time={1700000000000} /></div>
    </div>,
  );
  const message = view.container.querySelector('.tcr-msg')!;
  expect(message.querySelector('.tcr-actions[data-show="hover"] .tcr-time')?.textContent).toBeTruthy();
  fireEvent.pointerMove(message);
  expect(message.hasAttribute('data-hot')).toBe(true);
  fireEvent.pointerLeave(message);
  expect(message.hasAttribute('data-hot')).toBe(false);
  view.unmount();
});

it('shows a clickable fork icon beside Reply and the timestamp on a saved answer', () => {
  const fork = vi.fn();
  const view = render(<MessageActions text="Earlier answer" onReply={vi.fn()} onFork={fork} time={1700000000000} />);
  const button = view.getByRole('button', { name: 'Fork conversation' });
  expect(button.querySelector('svg')).toBeTruthy();
  expect(button.previousElementSibling?.getAttribute('aria-label')).toBe('Reply');
  expect(button.nextElementSibling?.classList.contains('tcr-time')).toBe(true);
  fireEvent.click(button);
  expect(fork).toHaveBeenCalledOnce();
  view.unmount();
});

it('offers Reply only for a response with text and passes the response to the composer', () => {
  const reply = vi.fn();
  const view = render(<MessageActions text="Question" align="end" />);
  expect(view.queryByRole('button', { name: /reply|rewind/i })).toBeNull();
  view.rerender(<MessageActions text="  " onReply={reply} />);
  expect(view.queryByRole('button', { name: 'Reply' })).toBeNull();
  const text = 'First line\nSecond line';
  view.rerender(<MessageActions text={text} onReply={reply} />);
  fireEvent.click(view.getByRole('button', { name: 'Reply' }));
  expect(reply).toHaveBeenCalledWith(text);
  view.unmount();
});
