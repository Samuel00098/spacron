// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { MessageActions } from './TerminalChatRich';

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
