// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProfileTools } from './ProfileTools';

const api = vi.hoisted(() => vi.fn());
vi.mock('$lib/platform/bridge', () => ({ getElectronBridge: () => ({ browser: { profileTools: api } }) }));
vi.mock('$lib/stores/preview', () => ({ openUrlInPreviewPanel: vi.fn() }));
afterEach(() => { cleanup(); api.mockReset(); });

const item = { id: 'eimadpbcbfnmbkopoojfekhnkhdbieeh', name: 'Dark Reader', enabled: true, canOpen: true };
it('only lists installed extensions and links to management in Tools', async () => {
  api.mockResolvedValue({ items: [item], message: '' });
  const manage = vi.fn();
  const ui = render(<ProfileTools partition="work" url="" onManage={manage} />);
  await ui.findByText('Dark Reader');
  expect(ui.queryByText('Ad blockers')).toBeNull();
  expect(ui.queryByText('Install')).toBeNull();
  fireEvent.click(ui.getByText('Manage'));
  expect(manage).toHaveBeenCalledOnce();
});

it('prefills the listing, excludes installed suggestions and installs for the chosen profile', async () => {
  api.mockResolvedValue({ items: [item], message: 'Requested' });
  const url = 'https://chromewebstore.google.com/detail/' + item.id;
  const ui = render(<ProfileTools partition="work" url={url} />);
  await ui.findByText('Enabled');
  expect(ui.queryByLabelText('Install Dark Reader')).toBeNull();
  expect(ui.getByDisplayValue(url)).toBeTruthy();
  fireEvent.click(ui.getByLabelText('Install uBlock Origin Lite'));
  await ui.findByText('Requested');
  expect(api).toHaveBeenLastCalledWith('work', { action: 'store', value: 'ddkjiahejlhfcafbddmgiahcphecmpfh' });
});

it('explains how to recover when running an older desktop build', async () => {
  api.mockRejectedValue(new Error('No handler registered for profileTools'));
  const ui = render(<ProfileTools partition="work" url="" />);
  await ui.findByText(/Update and restart/);
  expect(ui.getByLabelText('Install AdGuard AdBlocker').closest('fieldset')?.disabled).toBe(true);
});
