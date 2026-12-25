// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('$lib/services/structured-chat/mcp-subagents', () => ({
  closeMcpSubagentPane: vi.fn(),
  removeMcpSubagent: vi.fn(),
}));

vi.mock('$lib/services/structured-chat/registry', () => ({
  answerStructuredSubagent: vi.fn(),
  cancelStructuredSubagent: vi.fn(),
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

import { SubagentCards } from './StructuredSubagentsPanel';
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
});
