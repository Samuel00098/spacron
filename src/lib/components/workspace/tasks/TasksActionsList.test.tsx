// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import TasksActionsList from './TasksActionsList';
import type { WorkflowJob, WorkflowRun } from '$lib/services/work-items';

const mock = vi.hoisted(() => ({
  listWorkflowRuns: vi.fn<() => Promise<WorkflowRun[]>>(),
  getWorkflowRunJobs: vi.fn<() => Promise<WorkflowJob[]>>(),
}));

vi.mock('$lib/services/work-items', () => ({
  listWorkflowRuns: mock.listWorkflowRuns,
  getWorkflowRunJobs: mock.getWorkflowRunJobs,
  getWorkflowJobLog: vi.fn(),
  rerunWorkflow: vi.fn(),
  cancelWorkflowRun: vi.fn(),
  workItemsLoadError: (_err: unknown, label: string) => `Failed to load ${label}`,
}));

vi.mock('$lib/stores/notification', () => ({ showToast: vi.fn() }));
vi.mock('$lib/stores/preview', () => ({ openUrlInPreviewPanel: vi.fn() }));
vi.mock('$lib/utils/clipboard', () => ({ copyTextToClipboard: vi.fn() }));

beforeEach(() => {
  mock.listWorkflowRuns.mockReset();
  mock.getWorkflowRunJobs.mockReset();
});

afterEach(cleanup);

it('renders long workflow titles, badges, and branches inside responsive folding containers', async () => {
  const longDependabotName =
    'npm_and_yarn in /. for @anthropic-ai/claude-agent-sdk, @codemirror/lang-html, @codemirror/lang-java, @codemirror/lang-markdown, @codemirror/lang-yaml, @codemirror/legacy-modes, @radix-ui/react-slot, @replit/codemirror-vim, @tiptap/extension-image';
  const longBranch = 'dependabot/npm_and_yarn/desktop-npm-patches-7d7b1b0e83-extra-long-branch-name';

  mock.listWorkflowRuns.mockResolvedValue([
    {
      id: 101,
      name: longDependabotName,
      displayTitle: longDependabotName,
      status: 'completed',
      conclusion: 'success',
      headBranch: longBranch,
      headSha: '41ac5a2e00000000000000000000000000000000',
      event: 'dynamic',
      runNumber: 45,
      createdAt: '2026-12-21T15:00:00Z',
      updatedAt: '2026-12-21T15:09:01Z',
      runStartedAt: '2026-12-21T15:00:00Z',
      htmlUrl: 'https://github.com/Samuel00098/spacron/actions/runs/101',
      actor: { login: 'dependabot[bot]', avatarUrl: '' },
    },
    {
      id: 102,
      name: 'Build',
      displayTitle: 'Bump the cargo-patches group with 10 updates',
      status: 'completed',
      conclusion: 'failure',
      headBranch: 'dependabot/cargo/src-tauri/cargo-patches-a37394bb32',
      headSha: '9760280e00000000000000000000000000000000',
      event: 'pull_request',
      runNumber: 46,
      createdAt: '2026-12-21T15:32:42Z',
      updatedAt: '2026-12-21T15:34:16Z',
      runStartedAt: '2026-12-21T15:32:42Z',
      htmlUrl: 'https://github.com/Samuel00098/spacron/actions/runs/102',
      actor: { login: 'dependabot[bot]', avatarUrl: '' },
    },
  ]);

  mock.getWorkflowRunJobs.mockResolvedValue([
    {
      id: 9001,
      runId: 101,
      name: 'build (windows-latest, windows-arm64, --target aarch64-pc-windows-msvc, aarch64-pc-windows-msvc)',
      status: 'completed',
      conclusion: 'success',
      startedAt: '2026-12-21T15:00:05Z',
      completedAt: '2026-12-21T15:08:50Z',
      htmlUrl: 'https://github.com/Samuel00098/spacron/actions/runs/101/job/9001',
      steps: [
        {
          name: 'Build Rust sidecar and run verification checks across workspace targets',
          status: 'completed',
          conclusion: 'success',
          number: 1,
          startedAt: '2026-12-21T15:00:10Z',
          completedAt: '2026-12-21T15:08:40Z',
        },
      ],
    },
  ]);

  const { container } = render(<TasksActionsList projectId="proj-1" />);

  await waitFor(() => {
    expect(screen.getByText(longDependabotName)).toBeTruthy();
  });

  expect(container.querySelector('.tasks-actions-root')).toBeTruthy();
  const cards = container.querySelectorAll('.actions-run-card');
  expect(cards).toHaveLength(2);

  // When workflow name equals displayTitle (e.g. Dependabot dynamic updates), do not duplicate it in a second badge.
  expect(cards[0].querySelector('.actions-workflow-badge')).toBeNull();
  // Distinct workflow names render in the bounded workflow badge with full tooltip.
  const buildBadge = cards[1].querySelector('.actions-workflow-badge');
  expect(buildBadge?.textContent).toBe('Build');
  expect(buildBadge?.getAttribute('title')).toBe('Build');

  const branchPill = cards[0].querySelector('.work-item-branch-pill');
  expect(branchPill?.getAttribute('title')).toBe(longBranch);

  // Expanding a card unfolds it and renders responsive job/step containers.
  fireEvent.click(cards[0]);
  await waitFor(() => {
    expect(cards[0].classList.contains('expanded')).toBe(true);
    expect(cards[0].querySelector('.actions-job-card')).toBeTruthy();
    expect(cards[0].querySelector('.actions-step-row')).toBeTruthy();
  });
});

it('keeps TasksStyles.css overflow-x hidden and folding rules intact for Actions cards', () => {
  const css = readFileSync(
    resolve(process.cwd(), 'src/lib/components/workspace/tasks/TasksStyles.css'),
    'utf8',
  );
  expect(css).toMatch(/\.work-items-list-container\s*\{[^}]*overflow-x:\s*hidden/s);
  expect(css).toMatch(/\.work-item-card\s*\{[^}]*max-width:\s*100%/s);
  expect(css).toMatch(/\.work-item-card\s*\{[^}]*min-width:\s*0/s);
  expect(css).toMatch(/\.actions-run-card\s+\.actions-run-title\s*\{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere/s);
  expect(css).toMatch(/\.actions-workflow-badge\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*100%/s);
  expect(css).toMatch(/\.work-item-branch-pill\s*\{[^}]*min-width:\s*0[^}]*max-width:\s*100%/s);
});
