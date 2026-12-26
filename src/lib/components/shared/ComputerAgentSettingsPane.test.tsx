// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ save: vi.fn(), toggle: vi.fn(), voice: vi.fn() }));
vi.mock('$lib/services/computer-agent', () => ({
  getComputerAgentChoice: () => ({ provider: 'claude', model: 'claude-big', access: 'full-access' }), saveComputerAgentChoice: mocks.save,
}));
vi.mock('$lib/services/computer-agent-ready', () => ({ thinkingCanBeSet: (provider: string) => provider !== 'gemini' }));
vi.mock('$lib/services/live-voice-settings', async (original) => ({ ...await original<object>(), saveScreenVoiceChoice: mocks.voice,
  listScreenVoiceModels: async () => [{ id: 'gpt-realtime-2', label: 'GPT Realtime 2' }], listScreenVoices: async () => [{ id: 'marin', label: 'marin' }],
  resolveScreenVoiceSettings: async (current: object, picked: { provider: string; model: string; voice: string }) => ({
    ...current, provider: picked.provider || 'google', model: picked.model || 'gemini-live-best', voice: picked.voice || 'Kore',
  }),
}));
vi.mock('$lib/services/agent-pill', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { agentPillEnabled: writable(false), agentPillShortcut: writable(null), toggleAgentPill: mocks.toggle };
});
vi.mock('$lib/stores/computerUse', () => ({ computerUseSupported: async () => true }));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({
  useStructuredAgentCatalog: () => [
    { agent: 'claude', command: 'claude', name: 'Claude Code', installed: true },
    { agent: 'codex', command: 'codex', name: 'Codex', installed: true },
  ],
  resolveStructuredAgentModels: () => [],
  loadStructuredAgentModels: async (agent: string) => [{ id: `${agent}-big`, label: `${agent} big`, isDefault: true, supportsFast: agent === 'codex', reasoningEfforts: ['low', 'medium', 'high'] }],
}));
vi.mock('$lib/components/terminal/LiveAgentVoice', () => ({
  default: ({ preview, disabled }: { preview: { provider: string; model: string; voice: string }; disabled: boolean }) =>
    disabled ? null : <p>{`preview ${preview.provider} ${preview.model} ${preview.voice}`}</p>,
}));
vi.mock('./useAgentBrand', () => ({ AgentBrandMark: () => null }));

import { computerUse } from '$lib/stores/settings';
import { get } from '$lib/stores/storeCompat';
import ComputerAgentSettingsPane from './ComputerAgentSettingsPane';

afterEach(cleanup);

it('picks the agent, turns the switches, and leads to the related settings', async () => {
  act(() => computerUse.set(false));
  const openTab = vi.fn();
  render(<ComputerAgentSettingsPane onOpenTab={openTab} />);

  expect(screen.getByRole('note').textContent).toMatch(/Experimental:/);
  fireEvent.click(screen.getByLabelText('Agent'));
  fireEvent.click(await screen.findByText('Codex'));
  // The old agent's model means nothing to the new one.
  expect(mocks.save).toHaveBeenCalledWith({ provider: 'codex', model: null, access: 'full-access' });
  fireEvent.click(screen.getByRole('button', { name: 'Toggle full access' }));
  expect(mocks.save).toHaveBeenLastCalledWith({ provider: 'codex', model: null, access: 'ask' });
  // Quick unless the user wants more care.
  expect(screen.getByLabelText('Thinking').textContent).toContain('Quick');
  fireEvent.click(screen.getByLabelText('Thinking'));
  fireEvent.click(await screen.findByText('High'));
  expect(mocks.save).toHaveBeenLastCalledWith({ provider: 'codex', model: null, access: 'ask', thinking: 'high' });

  // Costs more, so it is off until picked.
  fireEvent.click(screen.getByRole('button', { name: 'Toggle fast mode' }));
  expect(mocks.save).toHaveBeenLastCalledWith({ provider: 'codex', model: null, access: 'ask', thinking: 'high', fast: true });

  fireEvent.click(screen.getByRole('button', { name: 'Toggle the pill' }));
  expect(mocks.toggle).toHaveBeenCalledTimes(1);
  const allow = screen.getByRole<HTMLButtonElement>('button', { name: 'Toggle computer use' });
  await waitFor(() => expect(allow.disabled).toBe(false));
  fireEvent.click(allow);
  expect(get(computerUse)).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: 'Voice settings' }));
  expect(openTab.mock.calls).toEqual([['voice']]);

  // What a call would use is named, never "Automatic", and can be heard.
  expect(await screen.findByText('preview google gemini-live-best Kore')).toBeTruthy();
  expect(screen.getByLabelText('Voice provider').textContent).toContain('Gemini');
  expect(screen.getByLabelText('Voice model').textContent).toContain('gemini-live-best');
  expect(screen.getByLabelText('Voice').textContent).toContain('Kore');
  expect(screen.queryByText('Automatic')).toBeNull();

  fireEvent.click(screen.getByLabelText('Voice provider'));
  fireEvent.click(await screen.findByText('OpenAI'));
  expect(mocks.voice).toHaveBeenLastCalledWith({ provider: 'openai', model: '', voice: '' });
  fireEvent.click(screen.getByLabelText('Voice model'));
  fireEvent.click(await screen.findByText('GPT Realtime 2'));
  fireEvent.click(screen.getByLabelText('Voice'));
  fireEvent.click(await screen.findByText('marin'));
  expect(mocks.voice).toHaveBeenLastCalledWith({ provider: 'openai', model: 'gpt-realtime-2', voice: 'marin' });

  // Switch between direct live screen control and computer agent delegation.
  const directRadio = screen.getByRole('radio', { name: /Voice acts directly on screen/ });
  const delegateRadio = screen.getByRole('radio', { name: /Voice hands tasks to the computer agent/ });
  expect(delegateRadio.getAttribute('aria-checked')).toBe('true');
  expect(directRadio.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(directRadio);
  expect(mocks.voice).toHaveBeenLastCalledWith({ provider: 'openai', model: 'gpt-realtime-2', voice: 'marin', controlMode: 'direct' });
  expect(directRadio.getAttribute('aria-checked')).toBe('true');
  // Changing voice provider keeps the chosen control mode.
  fireEvent.click(screen.getByLabelText('Voice provider'));
  fireEvent.click(await screen.findByText('Gemini Live'));
  expect(mocks.voice).toHaveBeenLastCalledWith({ provider: 'google', model: '', voice: '', controlMode: 'direct' });
  fireEvent.click(delegateRadio);
  expect(mocks.voice).toHaveBeenLastCalledWith({ provider: 'google', model: '', voice: '', controlMode: 'delegate' });
});
