// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('$lib/stores/notification', () => ({ showToast: h.toast }));
vi.mock('$lib/services/backend', () => ({ backendInvoke: h.invoke }));

import { PastedKeyList, pasteKeysPrivately, secureBeforeSend } from './PastedKeys';

// Built at runtime so secret scanners do not flag this file.
// Each test gets its own, since a key sent as text once stays allowed.
let key = '';
let n = 0;

function Box({ readable }: { readable?: boolean }) {
  const [draft, setDraft] = useState('use  please');
  return (
    <>
      <PastedKeyList draft={draft} setDraft={setDraft} />
      <textarea value={draft} onChange={(event) => setDraft(event.target.value)} onPaste={(event) => pasteKeysPrivately(event, setDraft, { readable })} />
    </>
  );
}
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
/** Returns false when the paste was taken over. */
const paste = (text: string) => {
  box().setSelectionRange(4, 4);
  return fireEvent.paste(box(), { clipboardData: { getData: () => text } });
};

beforeEach(() => {
  key = ['sk', 'proj', `aB3dE6gH9jK2mN5pQ8sT1vW4xY7zA${++n}`].join('-');
  h.toast.mockReset();
  h.invoke.mockReset();
  h.invoke.mockImplementation(async (command: string) => (command === 'pasted_secret_save' ? 'C:/keys/a.txt' : undefined));
});
afterEach(cleanup);

it('keeps a pasted key out of the draft and can put it back', async () => {
  render(<Box />);
  expect(paste(key)).toBe(false);
  await waitFor(() => expect(box().value).toContain('C:/keys/a.txt'));
  expect(box().value).toMatch(/^use \[OPENAI_API_KEY .*\] please$/);
  expect(box().value).not.toContain(key);
  expect(screen.getByText(`••••${key.slice(-4)}`)).toBeTruthy();

  fireEvent.click(screen.getByText('Paste as text'));
  expect(box().value).toBe(`use ${key} please`);
  expect(screen.queryByRole('group')).toBeNull();
  expect(h.invoke).toHaveBeenCalledWith('pasted_secret_delete', { path: 'C:/keys/a.txt' });
});

it('leaves an ordinary paste alone', () => {
  render(<Box />);
  expect(paste('hello')).toBe(true);
  expect(h.invoke).not.toHaveBeenCalled();
});

it('says so when saving fails and lets the second paste through', async () => {
  h.invoke.mockRejectedValue(new Error('disk full'));
  render(<Box />);
  expect(paste(key)).toBe(false);
  await waitFor(() => expect(h.toast).toHaveBeenCalledOnce());
  expect(box().value).toBe('use  please');
  expect(paste(key)).toBe(true);
});

it('warns instead of saving when the agent cannot open the file', () => {
  render(<Box readable={false} />);
  expect(paste(key)).toBe(true);
  expect(h.toast).toHaveBeenCalledOnce();
  expect(h.invoke).not.toHaveBeenCalled();
});

it('does not hide a key again on send once it was put back as text', async () => {
  render(<Box />);
  paste(key);
  await waitFor(() => expect(box().value).toContain('C:/keys/a.txt'));
  fireEvent.click(screen.getByText('Paste as text'));
  expect(await secureBeforeSend(box().value)).toBe(box().value);
});

it('sends once when Enter is pressed twice while a key is being saved', async () => {
  const [first, second] = await Promise.all([secureBeforeSend(`use ${key}`), secureBeforeSend(`use ${key}`)]);
  expect(first).toContain('C:/keys/a.txt');
  expect(second).toBeNull();
});
