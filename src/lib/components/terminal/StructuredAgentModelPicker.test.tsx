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
      : agent === 'codex' ? ['default', 'gpt-6.3-astra', 'legacy-model'] : ['github-copilot/claude-haiku-5-5'];
    return ids.map(id => ({ id, label: id, reasoningEfforts: ['medium', 'xhigh'] }));
  },
}));

it('formats model names and selects the original provider ID with a shortcut', () => {
  const onSelect = vi.fn();
  const view = render(<StructuredAgentModelPicker activeAgent="claude" activeModel="opus"
    activeEffort="medium" liveState={null} onSelect={onSelect} />);
  fireEvent.click(screen.getByText('Opus 5.6'));
  expect(screen.getByText('codex').className).toBe('structured-agent-name');
  expect(screen.getByText('Claude Opus 5.6')).toBeTruthy();
  expect(screen.getByText('Extra High')).toBeTruthy();
  expect(screen.queryByText(/default/i)).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: 'opencode' }));
  expect(screen.queryByText(/default/i)).toBeNull();
  expect(screen.getByText('GitHub Copilot')).toBeTruthy();
  fireEvent.click(screen.getByRole('option', { name: 'codex' }));
  expect(screen.getByRole('option', { name: /GPT-6.3-Astra/ })).toBeTruthy();
  expect(screen.getAllByText('Opus 5.6')).toHaveLength(2);
  expect(screen.queryByText('legacy-model')).toBeNull();
  fireEvent.click(screen.getByText('Show more'));
  expect(screen.getByText('legacy-model')).toBeTruthy();
  expect(screen.queryByText(/default/i)).toBeNull();
  fireEvent.click(screen.getByText('Show less'));
  expect(screen.queryByText('legacy-model')).toBeNull();
  expect(screen.getByText('Show more')).toBeTruthy();
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'Claude Opus' } });
  expect(screen.getByText('Claude Opus 5.6')).toBeTruthy();
  fireEvent.change(search, { target: { value: 'GPT-6.3-Astra' } });
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(screen.getByRole('option', { name: /GPT-6.3-Astra/ }));
  fireEvent.keyDown(search, { ctrlKey: true, key: '1' });
  expect(onSelect).toHaveBeenCalledWith('codex', 'gpt-6.3-astra', 'medium');
  view.unmount();
});

it('stays open through a model and reasoning pick until the user clicks outside', () => {
  const onSelect = vi.fn();
  const picker = (applying: boolean) => <StructuredAgentModelPicker activeAgent="claude" activeModel="opus"
    activeEffort="medium" liveState={null} disabled={applying} applying={applying} onSelect={onSelect} />;
  const view = render(picker(false));
  fireEvent.click(screen.getByText('Opus 5.6'));
  fireEvent.click(screen.getByRole('option', { name: 'codex' }));
  fireEvent.click(screen.getByRole('option', { name: /GPT-6.3-Astra/ }));
  view.rerender(picker(true));
  fireEvent.click(screen.getByRole('radio', { name: 'Extra High' }));
  expect(onSelect).toHaveBeenLastCalledWith('codex', 'gpt-6.3-astra', 'xhigh');
  expect(screen.getByRole('searchbox')).toBeTruthy();
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole('searchbox')).toBeNull();
  view.unmount();
});

it('keeps the same footer when the newly selected model has no switches', () => {
  const picker = (fast: boolean) => <StructuredAgentModelPicker activeAgent="claude"
    activeModel={fast ? 'opus' : 'sonnet'} activeEffort="medium" liveState={null}
    onSelect={vi.fn()} onToggle={vi.fn()}
    toggles={fast ? [{ id: 'fast', label: 'Fast', hint: '', on: false }] : []} />;
  const view = render(picker(true));
  fireEvent.click(screen.getByText('Opus 5.6'));
  const footer = screen.getByText('Fast').closest('.structured-agent-footer');
  expect(footer).toBeTruthy();
  view.rerender(picker(false));
  expect(screen.queryByText('Fast')).toBeNull();
  expect(view.container.querySelector('.structured-agent-footer')).toBe(footer);
  view.rerender(picker(true));
  expect(screen.getByText('Fast').closest('.structured-agent-footer')).toBe(footer);
  view.unmount();
});
