// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProviderUsage } from '$lib/stores/usage';

const mocks = vi.hoisted(() => ({
  redeemResetCredit: vi.fn(),
}));

vi.mock('$lib/stores/usage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/stores/usage')>();
  return {
    ...actual,
    redeemResetCredit: mocks.redeemResetCredit,
  };
});

import ResetCredits from './ResetCredits';

function claudeProvider(partial: Partial<ProviderUsage> = {}): ProviderUsage {
  return {
    provider: 'claude',
    command: 'claude',
    name: 'Claude Code',
    status: 'ok',
    plan: 'pro',
    account: null,
    windows: [],
    resetCreditsAvailable: 1,
    resetCredits: [
      {
        id: 'full-reset-2612',
        resetType: 'One full limit reset (December 2026)',
        expiresAtIso: '2026-12-25T07:59:00+00:00',
        usableNow: true,
        unavailableReason: null,
      },
    ],
    error: null,
    note: null,
    fetchedAt: 0,
    ...partial,
  };
}

describe('ResetCredits', () => {
  afterEach(() => cleanup());
  beforeEach(() => {
    mocks.redeemResetCredit.mockReset();
  });

  it('shows Claude reset credits and confirms before redeeming', async () => {
    mocks.redeemResetCredit.mockResolvedValue('reset');
    const now = Date.parse('2026-12-24T10:00:00Z');
    render(<ResetCredits provider={claudeProvider()} now={now} />);

    expect(screen.getByText('1 reset credit available')).toBeTruthy();
    expect(screen.getByText('One full limit reset (December 2026)')).toBeTruthy();
    expect(screen.getByText('expires in 22h')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    expect(mocks.redeemResetCredit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm use' }));
    await waitFor(() => {
      expect(mocks.redeemResetCredit).toHaveBeenCalledWith('claude', 'full-reset-2612');
      expect(screen.getByText('Reset used. Your limits have been refreshed.')).toBeTruthy();
    });
  });

  it('marks credits as At limit only when usableNow is false', () => {
    const now = Date.parse('2026-12-24T10:00:00Z');
    render(
      <ResetCredits
        provider={claudeProvider({
          resetCredits: [
            {
              id: 'five-hour-reset',
              resetType: '5-hour limit reset',
              expiresAtIso: '2026-12-27T00:00:00Z',
              usableNow: false,
              unavailableReason: 'not_limited',
            },
          ],
        })}
        now={now}
      />,
    );

    expect(screen.getByText('At limit only')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use' })).toBeNull();
  });

  it('hides the reset section when Codex has 0 reset credits (matching Claude)', () => {
    const now = Date.parse('2026-12-24T10:00:00Z');
    const { container } = render(
      <ResetCredits
        provider={claudeProvider({
          provider: 'codex',
          command: 'codex',
          name: 'Codex',
          plan: 'plus',
          resetCreditsAvailable: 0,
          resetCredits: [],
        })}
        now={now}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('formats Codex reset credits with the same readable UI and 2-click flow as Claude', async () => {
    mocks.redeemResetCredit.mockResolvedValue('reset');
    const now = Date.parse('2026-12-24T10:00:00Z');
    render(
      <ResetCredits
        provider={claudeProvider({
          provider: 'codex',
          command: 'codex',
          name: 'Codex',
          plan: 'plus',
          resetCreditsAvailable: 1,
          resetCredits: [
            {
              id: 'RateLimitResetCredit_one',
              resetType: 'weekly',
              expiresAtIso: '2026-12-26T10:00:00Z',
              usableNow: true,
              unavailableReason: null,
            },
          ],
        })}
        now={now}
      />,
    );

    expect(screen.getByText('1 reset credit available')).toBeTruthy();
    expect(screen.getByText('Weekly limit reset')).toBeTruthy();
    expect(screen.getByText('expires in 2d')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm use' }));

    await waitFor(() => {
      expect(mocks.redeemResetCredit).toHaveBeenCalledWith('codex', 'RateLimitResetCredit_one');
      expect(screen.getByText('Reset used. Your limits have been refreshed.')).toBeTruthy();
    });
  });
});
