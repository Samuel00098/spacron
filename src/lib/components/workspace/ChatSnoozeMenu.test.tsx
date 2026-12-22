// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChatSnoozeMenu from './ChatSnoozeMenu';
import { SNOOZE_INDEFINITELY } from './chatRecency';

let host: HTMLDivElement;
let root: Root;
const onPick = vi.fn();
const onClose = vi.fn();

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  onPick.mockReset();
  onClose.mockReset();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<ChatSnoozeMenu anchor={host} title="Fix login" onPick={onPick} onClose={onClose} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.chat-snooze-menu button')]
  .find((item) => item.textContent?.startsWith(label))!;

it('picks a time from the list', async () => {
  await act(async () => button('Indefinitely').click());
  expect(onPick).toHaveBeenCalledWith(SNOOZE_INDEFINITELY);
});

it('takes a custom date, starting from tomorrow', async () => {
  await act(async () => button('Custom').click());
  expect(document.querySelector<HTMLInputElement>('.chat-snooze-menu input')!.value).not.toBe('');
  await act(async () => button('Snooze').click());
  expect(onPick.mock.calls[0][0]).toBeGreaterThan(Date.now());
});

it('closes on Escape and on a click elsewhere', async () => {
  await act(async () => { button('In 1 hour').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(onPick).not.toHaveBeenCalled();
});
