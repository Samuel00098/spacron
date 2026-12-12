import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { discoveredAgentBrand, onAgentLogoReady } from './useAgentBrand';

const fetchLogo = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: fetchLogo }));
vi.mock('$lib/stores/zustand/theme', () => ({ useThemeStore: vi.fn() }));
vi.mock('$lib/utils/storage', () => ({ loadJson: () => ({}) }));

it('shares a single lookup and notifies the phone when both logo variants arrive', async () => {
  const refresh = vi.fn();
  const unsubscribe = onAgentLogoReady(refresh);
  expect(discoveredAgentBrand('codex', 'Codex', 'dark')).toBeNull();
  expect(fetchLogo).not.toHaveBeenCalled();
  fetchLogo.mockResolvedValue({dark:'dark.png',light:'light.png'});
  const logo = (theme:'dark'|'light') => discoveredAgentBrand('example-cli', 'Example CLI', theme);
  expect(logo('dark')).toBeNull();
  expect(logo('light')).toBeNull();
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(renderToStaticMarkup(logo('dark')?.mark)).toContain('dark.png');
  expect(renderToStaticMarkup(logo('light')?.mark)).toContain('light.png');
  expect(fetchLogo).toHaveBeenCalledTimes(1);
  unsubscribe();
});
