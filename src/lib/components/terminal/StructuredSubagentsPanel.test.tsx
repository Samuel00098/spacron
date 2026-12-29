// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('$lib/services/structured-chat/mcp-subagents', () => ({
  closeMcpSubagentPane: vi.fn(),
  removeMcpSubagent: vi.fn(),
}));

vi.mock('$lib/services/structured-chat/panes', () => ({
  structuredChatPanes: { subscribe: (fn: (v: Record<number, string>) => void) => { fn({}); return () => {}; } },
}));

vi.mock('$lib/services/structured-chat/registry', () => ({
  answerStructuredSubagent: vi.fn(),
  cancelStructuredSubagent: vi.fn(),
  getStructuredChat: () => null,
  getStructuredSubagents: () => [],
  openStructuredSubagent: vi.fn(),
  subscribeStructuredChat: () => () => {},
  subscribeStructuredSubagents: () => () => {},
}));

vi.mock('$lib/stores/notification', () => ({
  showToast: vi.fn(),
}));

vi.mock('$lib/stores/terminal', () => ({
  getAgentDisplayName: (agent: string) => agent,
}));

import { SubagentCards, SubagentSpawnReceipts } from './StructuredSubagentsPanel';
import type { StructuredSubagentSession } from '$lib/services/structured-chat/provider';

const makeChild = (id: string, status: StructuredSubagentSession['status']): StructuredSubagentSession => ({
  id,
  parentSessionId: 1,
  agent: 'claude',
  assignment: 'Check tests',
  status,
  origin: 'native',
  startedAt: 1,
});

const actions = {
  onOpen: vi.fn(),
  onCancel: vi.fn().mockResolvedValue(undefined),
  onReply: vi.fn().mockResolvedValue(undefined),
  onClose: vi.fn().mockResolvedValue(undefined),
  onRemove: vi.fn().mockResolvedValue(undefined),
};

describe('SubagentCards', () => {
  it('renders while at least one subagent is active and hides once all finish', () => {
    const { container, rerender } = render(
      <SubagentCards
        {...actions}
        children={[makeChild('a', 'running'), makeChild('b', 'completed')]}
      />,
    );
    expect(container.querySelector('.sc-children')).not.toBeNull();

    rerender(
      <SubagentCards
        {...actions}
        children={[makeChild('a', 'completed'), makeChild('b', 'completed')]}
      />,
    );
    expect(container.querySelector('.sc-children')).toBeNull();
  });

  it('drills down into a subagent transcript and full activity timeline and navigates back', () => {
    const detailed: StructuredSubagentSession = {
      ...makeChild('sub-1', 'running'),
      name: 'Verifier',
      model: 'claude-sonnet-4-6',
      output: 'All 12 unit tests pass.',
      log: Array.from({ length: 8 }, (_, idx) => ({ at: 1000 + idx * 1000, kind: 'tool', text: `Step ${idx + 1}` })),
    };
    const { container, unmount } = render(<SubagentCards {...actions} children={[detailed]} />);
    fireEvent.click(container.querySelector('.sc-children-header > button')!);
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }));

    expect(screen.getByRole('region', { name: /Subagent inspector: Verifier/i })).toBeTruthy();
    expect(screen.getByText('All 12 unit tests pass.')).toBeTruthy();
    expect(screen.getByText('Step 1')).toBeTruthy();
    expect(screen.getByText('Step 8')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Back to parent chat' }));
    expect(container.querySelector('.sc-children')).not.toBeNull();
    unmount();
  });

  it('lets the user inspect completed subagents directly from SubagentSpawnReceipts', () => {
    const completed: StructuredSubagentSession = {
      ...makeChild('sub-done', 'completed'),
      name: 'Researcher',
      startedAt: 1_000,
      completedAt: 16_000,
      output: 'Found root cause in parser.',
    };
    const { unmount } = render(
      <SubagentSpawnReceipts
        receipts={[{ id: 'sub-done', agent: 'claude', assignment: 'Check tests', startedAt: 1_000 }]}
        subagents={[completed]}
      />,
    );
    expect(screen.getByText(/Completed · 15s/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }));
    expect(screen.getByText('Found root cause in parser.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByText('Found root cause in parser.')).toBeNull();
    unmount();
  });
});
