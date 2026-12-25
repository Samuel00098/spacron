// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  run: vi.fn(async (..._args: unknown[]) => {}), toggle: vi.fn(),
  voice: undefined as undefined | { onSend: (text: string) => Promise<string>; onScreenView: unknown },
}));
vi.mock('$lib/services/agent-pill', async () => {
  const { writable } = await import('$lib/stores/storeCompat');
  return { agentPillEnabled: writable(false), screenVoice: writable(null), pillAgentState: writable({ busy: false, waitingForApproval: false, reply: '' }), runPillTask: mocks.run, toggleAgentPill: mocks.toggle };
});
vi.mock('$lib/components/terminal/LiveAgentVoice', () => ({
  default: (props: typeof mocks.voice) => { mocks.voice = props; return null; },
}));
import ComputerAgent from './ComputerAgent';

afterEach(cleanup);

it('brings the pill up straight away, with nothing in between', () => {
  render(<ComputerAgent />);
  fireEvent.click(screen.getByRole('button', { name: 'Computer agent' }));
  expect(mocks.toggle).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('button')).toHaveLength(1);
});

it("gives the voice agent's tasks to the pill, and tells it when one could not start", async () => {
  render(<ComputerAgent />);
  expect(mocks.voice!.onScreenView).toBeTypeOf('function');
  await expect(mocks.voice!.onSend('Open Downloads')).resolves.toContain('Given to the agent');
  expect(mocks.run).toHaveBeenCalledWith('Open Downloads');
  mocks.run.mockRejectedValueOnce(new Error('Not signed in'));
  await expect(mocks.voice!.onSend('Open Downloads')).rejects.toThrow('Not signed in');
});
