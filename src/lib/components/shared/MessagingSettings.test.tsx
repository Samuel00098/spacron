// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ invoke: vi.fn(), status: { platforms: [], links: [] } as any }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/preview', () => ({ openUrlInPreviewPanel: vi.fn() }));
vi.mock('$lib/services/bots/bots', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { bots: writable([{ id: 'b1', name: 'Helper', boxId: 'local', access: 'full' }]) };
});
import MessagingSettings from './MessagingSettings';
import { messagingStatus } from '$lib/services/messaging';

afterEach(cleanup);
const platform = (name: string, status: string) => ({ platform: name, status, name: status === 'off' ? null : 'helper', accountId: null, error: null });

it('connects with a token, shows a code, and warns before a full-access bot is opened to everyone', async () => {
  h.status = { platforms: [platform('slack', 'off'), platform('telegram', 'connected')], links: [{ id: 'l1', platform: 'telegram', chatName: 'Team', userName: 'Ama', botId: 'b1', anyone: true }] };
  h.invoke.mockImplementation(async (command: string) => (command === 'messaging_pair' ? { code: 'ABC', botId: 'b1', expiresAt: Date.now() + 60_000 } : { ...h.status }));
  render(<MessagingSettings />);
  const token = await screen.findByLabelText('Slack bot token');
  const connect = screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement;
  fireEvent.change(token, { target: { value: 'xoxb-1' } });
  expect(connect.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Slack app-level token'), { target: { value: 'xapp-1' } });
  fireEvent.click(connect);
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('messaging_connect', { platform: 'slack', token: 'xoxb-1', appToken: 'xapp-1' }));
  expect((token as HTMLInputElement).value).toBe('');
  expect(screen.getByText(/can run commands on this PC without asking/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Get a code' }));
  expect(await screen.findByText('pair ABC')).toBeTruthy();
});

it('says so when the app behind it does not know chat apps yet', async () => {
  messagingStatus.set({ platforms: [], links: [] });
  h.invoke.mockRejectedValue('unknown command');
  render(<MessagingSettings />);
  expect((await screen.findByRole('alert')).textContent).toContain('open it again');
});
