// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TerminalScreenVoice, { TERMINAL_IDLE_MS } from './TerminalScreenVoice';

const mocks = vi.hoisted(() => ({ states: [] as { busy: boolean; reply: string }[], screen: 'hello' }));

vi.mock('./LiveAgentVoice', () => ({
  default: ({ agentState }: { agentState: { busy: boolean; reply: string } }) => {
    mocks.states.push(agentState);
    return null;
  },
}));
vi.mock('$lib/services/terminal-screen', () => ({ readTerminalScreen: () => mocks.screen }));
vi.mock('$lib/services/terminal-chat', () => ({ serialPaneWrite: vi.fn() }));
vi.mock('$lib/stores/terminal', () => ({ sendAgentPromptDirect: vi.fn(), writeToSession: vi.fn() }));

afterEach(() => { cleanup(); vi.useRealTimers(); mocks.states.length = 0; });

const last = () => mocks.states[mocks.states.length - 1];

it('reads the terminal screen and reports done only after the pane stays quiet', () => {
  vi.useFakeTimers();
  const props = { sessionId: 1, isRunning: true, projectName: 'Freebuff' };
  const { rerender } = render(<TerminalScreenVoice {...props} executing />);
  expect(last().busy).toBe(true);
  expect(last().reply).toBe('hello');

  rerender(<TerminalScreenVoice {...props} executing={false} />);
  act(() => { vi.advanceTimersByTime(TERMINAL_IDLE_MS - 500); });
  expect(last().busy).toBe(true);
  act(() => { vi.advanceTimersByTime(600); });
  expect(last().busy).toBe(false);
});
