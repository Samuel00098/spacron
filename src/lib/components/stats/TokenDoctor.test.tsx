// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import TokenDoctor from './TokenDoctor';
import type { DoctorReport } from '$lib/services/token-doctor';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('$lib/components/shared/useAgentBrand', () => ({
  AgentBrandMark: ({ name }: { name: string }) => <span data-testid={`brand-${name}`} />,
}));

const SAMPLE_REPORT: DoctorReport = {
  days: 7,
  agents: [
    { agent: 'claude', sessions: 11, totalTokens: 160_100_000 },
    { agent: 'codex', sessions: 18, totalTokens: 197_200_000 },
  ],
  sessions: [
    {
      id: 's1',
      agent: 'claude',
      project: 'spacron',
      model: 'claude-opus-5-5',
      effort: 'medium',
      lastActiveMs: Date.UTC(2026, 11, 13, 2, 47),
      replies: 332,
      totalTokens: 87_500_000,
      cachedTokens: 86_400_000,
      outputTokens: 219_000,
      startContext: 126_000,
      peakContext: 366_000,
      bigOutputs: 0,
      toolOutputChars: 0,
    },
    {
      id: 's2',
      agent: 'codex',
      project: 'limbsimple crm',
      model: 'gpt-6.3-astra',
      effort: 'medium',
      lastActiveMs: Date.UTC(2026, 11, 17, 18, 46),
      replies: 647,
      totalTokens: 55_200_000,
      cachedTokens: 54_200_000,
      outputTokens: 154_000,
      startContext: 10_000,
      peakContext: 150_000,
      bigOutputs: 0,
      toolOutputChars: 0,
    },
  ],
};

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue(SAMPLE_REPORT);
});

afterEach(cleanup);

describe('TokenDoctor', () => {
  it('fetches on demand, opens as an expandable dropdown, and toggles report & session rows', async () => {
    render(<TokenDoctor />);

    // Starts collapsed with no network/IPC calls.
    expect(invoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /check my sessions/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /hide report/i })).toBeDefined();
    });
    expect(invoke).toHaveBeenCalledTimes(1);

    // First session starts expanded; second starts collapsed.
    expect(screen.getByText(/Carried 126k tokens before the first reply/i)).toBeDefined();
    expect(screen.queryByText(/Long conversation: 647 replies/i)).toBeNull();

    // Expanding second session reveals its diagnosis.
    fireEvent.click(screen.getByRole('button', { name: /limbsimple crm/i }));
    expect(screen.getByText(/Long conversation: 647 replies/i)).toBeDefined();

    // Collapse all folds both sessions; Expand all opens both again.
    fireEvent.click(screen.getByRole('button', { name: /collapse all/i }));
    expect(screen.queryByText(/Carried 126k tokens before the first reply/i)).toBeNull();
    expect(screen.queryByText(/Long conversation: 647 replies/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /expand all/i }));
    expect(screen.getByText(/Carried 126k tokens before the first reply/i)).toBeDefined();
    expect(screen.getByText(/Long conversation: 647 replies/i)).toBeDefined();

    // Collapsing the outer report dropdown hides the list without re-fetching.
    fireEvent.click(screen.getByRole('button', { name: /hide report/i }));
    expect(screen.queryByText(/Carried 126k tokens before the first reply/i)).toBeNull();
    expect(screen.getByText('2 sessions')).toBeDefined();

    // Re-opening does not re-fetch.
    fireEvent.click(screen.getByRole('button', { name: /show report/i }));
    expect(screen.getByText(/Carried 126k tokens before the first reply/i)).toBeDefined();
    expect(invoke).toHaveBeenCalledTimes(1);

    // Check again triggers a fresh invoke.
    fireEvent.click(screen.getByRole('button', { name: /check again/i }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledTimes(2);
    });
  });
});
