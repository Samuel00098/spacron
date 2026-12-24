// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Terminal } from '@xterm/xterm';
import { afterEach, expect, it, vi } from 'vitest';
import TerminalFind from './TerminalFind';

vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
HTMLCanvasElement.prototype.getContext = (() => null) as never;
afterEach(cleanup);

it('finds text from the newest output and steps through it', async () => {
  const term = new Terminal({ cols: 40, rows: 5, allowProposedApi: true });
  const host = document.body.appendChild(document.createElement('div'));
  term.open(host);
  await new Promise<void>((done) => term.write('error one\r\nfine\r\nerror two\r\nerror three', done));
  const onClose = vi.fn();
  const row = () => term.getSelectionPosition()?.start.y;
  const view = render(<TerminalFind term={term} onClose={onClose} />);
  const input = screen.getByLabelText('Find in terminal');
  expect(document.activeElement).toBe(input);

  fireEvent.change(input, { target: { value: 'error' } });
  await waitFor(() => expect(screen.getByText('3 of 3')).toBeTruthy());
  expect(row()).toBe(3);
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(screen.getByText('2 of 3')).toBeTruthy());
  expect(row()).toBe(2);
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  await waitFor(() => expect(screen.getByText('3 of 3')).toBeTruthy());

  fireEvent.change(input, { target: { value: 'missing' } });
  await waitFor(() => expect(screen.getByText('No results')).toBeTruthy());
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledOnce();
  view.unmount();
  term.dispose();
});
