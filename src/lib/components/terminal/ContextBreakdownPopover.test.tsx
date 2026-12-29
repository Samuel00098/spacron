// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('$lib/stores/terminal', () => ({}));
vi.mock('$lib/services/structured-chat/background-compact', () => ({
  formatCompactSavings: (before: number | null, after: number | null) => {
    if (!before || !after || after >= before) return null;
    const pct = Math.round(((before - after) / before) * 100);
    return `${Math.round(before / 1000)}k → ${Math.round(after / 1000)}k (-${pct}%)`;
  },
}));

import { ContextRing } from './ContextBreakdownPopover';

describe('ContextRing background compact controls', () => {
  it('offers one-click background compact when idle, queued cancel while busy, and shows savings', () => {
    const onCompact = vi.fn();
    const onCancelCompact = vi.fn();
    const usage = { used: 150_000, window: 200_000, estimated: false };

    const view = render(
      <ContextRing
        usage={usage}
        canCompact
        working={false}
        onCompact={onCompact}
        onCancelCompact={onCancelCompact}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Context:/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Compact now' }));
    expect(onCompact).toHaveBeenCalledTimes(1);

    view.rerender(
      <ContextRing
        usage={usage}
        canCompact
        working
        compactState={{ paneId: 1, agent: 'claude', status: 'queued', tokensBefore: 150_000, tokensAfter: null, automatic: false, updatedAt: 1 }}
        onCompact={onCompact}
        onCancelCompact={onCancelCompact}
      />,
    );
    expect(screen.getByText('Compact queued')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancelCompact).toHaveBeenCalledTimes(1);

    view.rerender(
      <ContextRing
        usage={{ used: 35_000, window: 200_000, estimated: false }}
        canCompact
        working={false}
        compactState={{ paneId: 1, agent: 'claude', status: 'done', tokensBefore: 150_000, tokensAfter: 35_000, automatic: false, updatedAt: 2 }}
        onCompact={onCompact}
        onCancelCompact={onCancelCompact}
      />,
    );
    expect(screen.getByText(/150k → 35k \(-77%\)/)).toBeTruthy();
    view.unmount();
  });
});
