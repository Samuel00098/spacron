// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import StructuredAgentModelPicker from './StructuredAgentModelPicker';

vi.mock('$lib/services/structured-chat/panes', () => ({ commandForStructuredAgent: (id: string) => id }));
vi.mock('$lib/services/agent-install', () => ({ openAgentInstallDocs: vi.fn() }));
vi.mock('../shared/useAgentBrand', () => ({ AgentBrandMark: () => null }));
vi.mock('$lib/services/structured-chat/agent-catalog', () => ({
  useStructuredAgentCatalog: () => ['claude', 'codex', 'opencode'].map(agent => ({
    agent, command: agent, name: agent, installed: true,
  })),
  loadStructuredAgentModels: async () => [],
  resolveStructuredAgentModels: (agent: string) => {
    const ids = agent === 'claude' ? ['default', 'claude-opus-5-6', 'sonnet']
      : agent === 'codex' ? ['gpt-6.3-astra'] : ['github-copilot/claude-haiku-5-5'];
    return ids.map(id => ({ id, label: id, reasoningEfforts: ['medium', 'xhigh'] }));
  },
}));

it('formats model names and selects the original provider ID with a shortcut', () => {
  const onSelect = vi.fn();
  const view = render(<StructuredAgentModelPicker activeAgent="claude" activeModel="opus"
    activeEffort="medium" liveState={null} onSelect={onSelect} />);
  fireEvent.click(screen.getByText('Opus 5.6'));
  expect(screen.getByText('Claude Opus 5.6')).toBeTruthy();
  expect(screen.getByText('Extra High')).toBeTruthy();
  expect(screen.queryByText(/default/i)).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: 'opencode' }));
  expect(screen.getByText('GitHub Copilot')).toBeTruthy();
  fireEvent.click(screen.getByRole('option', { name: 'codex' }));
  expect(screen.getByRole('option', { name: /GPT-6.3-Astra/ })).toBeTruthy();
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'GPT-6.3-Astra' } });
  fireEvent.keyDown(search, { ctrlKey: true, key: '1' });
  expect(onSelect).toHaveBeenCalledWith('codex', 'gpt-6.3-astra', 'medium');
  view.unmount();
});
