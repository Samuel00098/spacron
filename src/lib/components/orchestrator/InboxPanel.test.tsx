// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { chatMessages, type ChatMessage } from '$lib/stores/orchestrator';
import { getClearedIds, getReadIds, inboxState } from '$lib/services/orchestrator/inbox';
import InboxBell from './InboxBell';
import InboxPanel from './InboxPanel';

vi.hoisted(() => vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() }));

vi.mock('$lib/services/project-state', () => ({
  readProjectState: vi.fn(async () => JSON.stringify({ cleared: ['old'] })),
  writeProjectState: vi.fn(),
}));

it('restores closed projects before counting and applies bulk actions beyond 40 rows', async () => {
  const report = (id: string, ts: number): ChatMessage => ({
    id, ts, role: 'assistant', text: '',
    completion: { status: 'done', agentName: 'Trinity', taskTitle: id, elapsedSec: 1 },
  });
  inboxState.set({});
  chatMessages.set({
    closed: [report('old', 100), report('hidden', 1)],
    recent: Array.from({ length: 40 }, (_, i) => report('recent-' + i, i + 2)),
  });
  const view = render(<><InboxBell /><InboxPanel /></>);
  expect(screen.getByTitle('Agent inbox').getAttribute('aria-label')).toBe('Agent inbox');
  fireEvent.click(await screen.findByLabelText('Agent inbox, 40 unread'));
  expect(getClearedIds('closed').has('old')).toBe(true);
  fireEvent.click(screen.getByText('Mark all read'));
  expect(getReadIds('closed').has('hidden')).toBe(true);
  fireEvent.click(screen.getByTitle('Clear inbox'));
  expect(getClearedIds('closed').has('hidden')).toBe(true);
  expect(screen.queryByText('hidden')).toBeNull();
  view.unmount();
});
