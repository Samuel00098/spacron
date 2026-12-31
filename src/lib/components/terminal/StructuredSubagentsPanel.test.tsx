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

import { spawnFailureReason, SubagentCards, SubagentSpawnReceipts } from './StructuredSubagentsPanel';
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

  it('renders a straight clickable line with thread title, agent label and elapsed time, opening pane subagents in the right sidebar', async () => {
    const { openStructuredSubagent } = await import('$lib/services/structured-chat/registry');
    vi.mocked(openStructuredSubagent).mockClear();
    const paneChild: StructuredSubagentSession = {
      ...makeChild('sub-pane', 'running'),
      agent: 'codex',
      childSessionId: 42,
      name: 'Neo',
      title: 'Repository overview research',
      startedAt: 1_000,
      completedAt: 17_000,
      assignment: 'Do a concise, read-only overview research pass on this repository (do not modify any files)',
    };
    const { unmount } = render(
      <SubagentSpawnReceipts
        receipts={[{ id: 'sub-pane', agent: 'codex', name: 'Neo', title: 'Repository overview research', assignment: paneChild.assignment, startedAt: 1_000 }]}
        subagents={[paneChild]}
      />,
    );
    const btn = screen.getByRole('button', { name: /Repository overview research/i });
    expect(btn.textContent).toContain('Repository overview research');
    expect(btn.textContent).toContain('codex');
    expect(btn.textContent).toContain('16s');
    expect(btn.textContent).not.toContain('Neo');
    fireEvent.click(btn);
    expect(openStructuredSubagent).toHaveBeenCalledWith('sub-pane', expect.anything());
    unmount();
  });

  it('falls back to inline drilldown when clicking a native subagent without a pane', () => {
    const completed: StructuredSubagentSession = {
      ...makeChild('sub-done', 'completed'),
      title: 'Check parser tests',
      startedAt: 1_000,
      completedAt: 16_000,
      output: 'Found root cause in parser.',
    };
    const { unmount } = render(
      <SubagentSpawnReceipts
        receipts={[{ id: 'sub-done', agent: 'claude', title: 'Check parser tests', assignment: 'Check tests', startedAt: 1_000 }]}
        subagents={[completed]}
      />,
    );
    const btn = screen.getByRole('button', { name: /Check parser tests/i });
    expect(btn.textContent).toContain('15s');
    fireEvent.click(btn);
    expect(screen.getByText('Found root cause in parser.')).toBeTruthy();
    fireEvent.click(btn);
    expect(screen.queryByText('Found root cause in parser.')).toBeNull();
    unmount();
  });

  it('summarises a group and only calls out states that need attention', () => {
    const child = (id: string, status: StructuredSubagentSession['status'], startedAt: number, completedAt?: number) =>
      ({ ...makeChild(id, status), title: `Task ${id}`, startedAt, completedAt });
    const show = (...children: StructuredSubagentSession[]) => (
      <SubagentSpawnReceipts
        receipts={children.map((c) => ({ id: c.id, agent: 'codex', title: c.title, assignment: 'x', startedAt: c.startedAt }))}
        subagents={children}
      />
    );
    const { rerender, unmount } = render(show(child('a', 'completed', 1_000, 64_000), child('b', 'completed', 2_000, 70_000)));
    expect(screen.getByText('2 subagents finished in 1m 9s')).toBeTruthy();
    // Runs from different turns: a span across the gap would be wrong.
    rerender(show(child('a', 'completed', 1_000, 5_000), child('b', 'completed', 900_000, 905_000)));
    expect(screen.getByText('2 subagents finished')).toBeTruthy();
    rerender(show(child('a', 'completed', 1_000, 5_000), child('b', 'needs-input', 2_000)));
    expect(screen.getByText('1 of 2 subagents working')).toBeTruthy();
    expect(screen.getByText('Needs your input')).toBeTruthy();
    rerender(show(child('a', 'completed', 1_000, 5_000), child('b', 'failed', 2_000, 6_000)));
    expect(screen.getByText('2 subagents ended')).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
    rerender(show(child('a', 'completed', 1_000, 5_000)));
    expect(screen.queryByText(/subagents/)).toBeNull();
    unmount();
  });

  it('shortens a long list but keeps rows that need attention', () => {
    const children = Array.from({ length: 9 }, (_, i) => ({
      ...makeChild(`c${i}`, i === 8 ? 'needs-input' : 'completed'), title: `Job ${i}`, startedAt: 1_000, completedAt: 9_000,
    }));
    const { unmount } = render(
      <SubagentSpawnReceipts
        receipts={children.map((c) => ({ id: c.id, agent: 'claude', title: c.title, assignment: 'x', startedAt: 1_000 }))}
        subagents={children}
      />,
    );
    expect(screen.queryByText('Job 5')).toBeNull();
    expect(screen.getByText('Job 8')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(screen.getByText('Job 5')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.queryByText('Job 5')).toBeNull();
    unmount();
  });
});

describe('spawnFailureReason', () => {
  it('gives the first line of what went wrong, and nothing for a working agent', () => {
    const failed = { ...makeChild('a', 'failed'), exit: { detail: 'Usage limit reached\nstack' } } as StructuredSubagentSession;
    expect(spawnFailureReason(failed)).toBe('Usage limit reached');
    expect(spawnFailureReason(makeChild('b', 'running'))).toBeFalsy();
  });
});
