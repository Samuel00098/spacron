// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/components/shared/useAgentBrand', () => ({
  AgentBrandMark: ({ command }: { command: string }) => <span data-testid={`brand-${command}`} />,
}));

import { SubagentSidebarSwitcher } from './SubagentSidebarSwitcher';

afterEach(cleanup);

describe('SubagentSidebarSwitcher', () => {
  it('stacks up to 3 subagent icons and lists titles with elapsed time on click', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const items = [
      { id: 's1', title: 'Codex overview', agent: 'codex', active: true, startedAt: 1_000, completedAt: 17_000 },
      { id: 's2', title: 'Claude tests', agent: 'claude', active: false, startedAt: 1_000, completedAt: 65_000 },
    ];
    render(<SubagentSidebarSwitcher items={items} onSelect={onSelect} onClose={onClose} />);

    expect(screen.getByTestId('brand-codex')).toBeTruthy();
    expect(screen.getByTestId('brand-claude')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /2 subagents/i }));
    const menu = screen.getByRole('menu', { name: 'Subagents' });
    expect(menu.textContent).toContain('Codex overview');
    expect(menu.textContent).toContain('16s');
    expect(menu.textContent).toContain('Claude tests');
    expect(menu.textContent).toContain('1m 4s');

    fireEvent.click(screen.getByRole('menuitem', { name: /Claude tests/i }));
    expect(onSelect).toHaveBeenCalledWith('s2');
  });
});
