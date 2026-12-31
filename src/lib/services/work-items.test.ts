import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  getRepoInfo,
  listIssues,
  getIssueDetails,
  createIssue,
  updateIssueState,
  addIssueComment,
  listPullRequests,
  createPullRequest,
  getPullRequestDetails,
  getPullRequestFiles,
  getPullRequestChecks,
  mergePullRequest,
  addPullRequestComment,
  submitPullRequestReview,
  listWorkflowRuns,
  getWorkflowRunJobs,
  getWorkflowJobLog,
  rerunWorkflow,
  cancelWorkflowRun,
  workItemsLoadError,
} from './work-items';

const mockInvoke = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

describe('work-items service', () => {
  it.each([
    ['issues', 'GitHub'],
    ['pull requests', 'GitHub'],
    ['actions', 'GitHub or GitLab'],
  ] as const)('explains a missing origin in %s', (feature, host) => {
    expect(workItemsLoadError("RPC 'source_control': Project has no origin remote configured.", feature))
      .toBe(`This repository has no origin remote. Connect it to ${host} to view ${feature}.`);
  });

  it('distinguishes unsupported remotes from authentication errors', () => {
    expect(workItemsLoadError('Origin remote is not a recognized GitHub repository.', 'pull requests'))
      .toContain('origin is not on GitHub');
    expect(workItemsLoadError('Origin remote is not a recognized GitHub or GitLab repository.', 'actions'))
      .toContain('origin is not on GitHub or GitLab');
    expect(workItemsLoadError(new Error('No authentication token found.'), 'issues'))
      .toBe('No authentication token found.');
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls getRepoInfo with correct command and args', async () => {
    mockInvoke.mockResolvedValueOnce({
      provider: 'github',
      owner: 'acme',
      repo: 'spacron',
      currentBranch: 'main',
      defaultBranch: 'main',
      remoteUrl: 'https://github.com/acme/spacron.git',
      hasToken: true,
    });

    const info = await getRepoInfo('proj-1', '/path/to/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_repo_info', {
      projectId: 'proj-1',
      repoPath: '/path/to/repo',
    });
    expect(info.provider).toBe('github');
    expect(info.repo).toBe('spacron');
  });

  it('lists issues with filters and pagination', async () => {
    mockInvoke.mockResolvedValueOnce([
      {
        id: 101,
        number: 42,
        title: 'Fix issue with tabs',
        body: 'Details here',
        state: 'open',
        author: { login: 'octocat', avatarUrl: '' },
        labels: [{ name: 'bug', color: 'ff0000' }],
        assignees: [],
        commentsCount: 2,
        createdAt: '2026-11-20T10:00:00Z',
        updatedAt: '2026-11-20T12:00:00Z',
        htmlUrl: 'https://github.com/acme/spacron/issues/42',
      },
    ]);

    const issues = await listIssues('proj-1', 'open', 1, '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_list_issues', {
      projectId: 'proj-1',
      repoPath: '/repo',
      stateFilter: 'open',
      page: 1,
      perPage: 30,
    });
    expect(issues).toHaveLength(1);
    expect(issues[0].number).toBe(42);
  });

  it('retrieves issue details and comments tuple', async () => {
    const mockIssue = {
      id: 1,
      number: 10,
      title: 'Issue 10',
      body: 'Body 10',
      state: 'open',
      author: { login: 'dev', avatarUrl: '' },
      labels: [],
      assignees: [],
      commentsCount: 1,
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-20T10:00:00Z',
      htmlUrl: 'https://github.com/acme/spacron/issues/10',
    };
    const mockComments = [
      {
        id: 50,
        author: { login: 'reviewer', avatarUrl: '' },
        body: 'Looks good',
        createdAt: '2026-11-20T11:00:00Z',
        updatedAt: '2026-11-20T11:00:00Z',
        htmlUrl: 'https://github.com/acme/spacron/issues/10#issuecomment-50',
      },
    ];

    mockInvoke.mockResolvedValueOnce([mockIssue, mockComments]);

    const res = await getIssueDetails('proj-1', 10, '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_get_issue_details', {
      projectId: 'proj-1',
      repoPath: '/repo',
      issueNumber: 10,
    });
    expect(res.issue.title).toBe('Issue 10');
    expect(res.comments).toHaveLength(1);
    expect(res.comments[0].author.login).toBe('reviewer');
  });

  it('creates an issue with title and body', async () => {
    mockInvoke.mockResolvedValueOnce({
      id: 2,
      number: 11,
      title: 'New bug',
      body: 'Bug desc',
      state: 'open',
      author: { login: 'me', avatarUrl: '' },
      labels: [],
      assignees: [],
      commentsCount: 0,
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-20T10:00:00Z',
      htmlUrl: 'https://github.com/acme/spacron/issues/11',
    });

    const created = await createIssue('proj-1', 'New bug', 'Bug desc', ['bug'], ['me'], '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_create_issue', {
      projectId: 'proj-1',
      repoPath: '/repo',
      title: 'New bug',
      body: 'Bug desc',
      labels: ['bug'],
      assignees: ['me'],
    });
    expect(created.number).toBe(11);
  });

  it('updates issue state and adds issue comments', async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    await updateIssueState('proj-1', 11, 'closed', '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_update_issue_state', {
      projectId: 'proj-1',
      repoPath: '/repo',
      issueNumber: 11,
      newState: 'closed',
    });

    mockInvoke.mockResolvedValueOnce({
      id: 70,
      author: { login: 'me', avatarUrl: '' },
      body: 'Closing this',
      createdAt: '2026-11-20T12:00:00Z',
      updatedAt: '2026-11-20T12:00:00Z',
      htmlUrl: 'https://github.com/acme/spacron/issues/11#issuecomment-70',
    });
    const comment = await addIssueComment('proj-1', 11, 'Closing this', '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_add_issue_comment', {
      projectId: 'proj-1',
      repoPath: '/repo',
      issueNumber: 11,
      body: 'Closing this',
    });
    expect(comment.id).toBe(70);
  });

  it('lists pull requests with branches and draft status', async () => {
    mockInvoke.mockResolvedValueOnce([
      {
        id: 201,
        number: 8,
        title: 'Feature PR',
        body: 'Implements feature',
        state: 'open',
        draft: false,
        author: { login: 'contributor', avatarUrl: '' },
        headBranch: 'feat/new-tasks',
        baseBranch: 'main',
        headSha: 'c0ffee1',
        commentsCount: 3,
        createdAt: '2026-11-20T10:00:00Z',
        updatedAt: '2026-11-20T12:00:00Z',
        htmlUrl: 'https://github.com/acme/spacron/pull/8',
      },
    ]);

    const prs = await listPullRequests('proj-1', 'open', 1, '/repo');
    expect(prs).toHaveLength(1);
    expect(prs[0].headBranch).toBe('feat/new-tasks');
    expect(prs[0].baseBranch).toBe('main');
  });

  it('fetches PR details, files diff, and checks summary', async () => {
    mockInvoke.mockResolvedValueOnce([
      {
        id: 201,
        number: 8,
        title: 'Feature PR',
        body: 'Implements feature',
        state: 'open',
        draft: false,
        author: { login: 'contributor', avatarUrl: '' },
        headBranch: 'feat/new-tasks',
        baseBranch: 'main',
        headSha: 'c0ffee1',
        commentsCount: 0,
        createdAt: '2026-11-20T10:00:00Z',
        updatedAt: '2026-11-20T12:00:00Z',
        htmlUrl: 'https://github.com/acme/spacron/pull/8',
      },
      [],
    ]);

    const prDetails = await getPullRequestDetails('proj-1', 8, '/repo');
    expect(prDetails.pr.headSha).toBe('c0ffee1');

    mockInvoke.mockResolvedValueOnce([
      {
        filename: 'src/main.rs',
        status: 'modified',
        additions: 10,
        deletions: 2,
        changes: 12,
        patch: '@@ -1,2 +1,10 @@',
      },
    ]);

    const files = await getPullRequestFiles('proj-1', 8, '/repo');
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe('src/main.rs');

    mockInvoke.mockResolvedValueOnce({
      total: 2,
      passed: 2,
      failed: 0,
      running: 0,
      checks: [
        {
          id: 301,
          name: 'CI / Test',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    });

    const checks = await getPullRequestChecks('proj-1', 'c0ffee1', '/repo');
    expect(checks.total).toBe(2);
    expect(checks.passed).toBe(2);
  });

  it('merges PR with squash method and expected head SHA safety', async () => {
    mockInvoke.mockResolvedValueOnce({
      success: true,
      sha: 'deadbeef123',
      message: 'Pull request successfully merged',
    });

    const result = await mergePullRequest('proj-1', 8, {
      method: 'squash',
      commitTitle: 'feat: add task panel tabs',
      commitMessage: 'squash commit body',
      expectedHeadSha: 'c0ffee1',
      repoPath: '/repo',
    });

    expect(mockInvoke).toHaveBeenCalledWith('source_control_merge_pr', {
      projectId: 'proj-1',
      repoPath: '/repo',
      prNumber: 8,
      method: 'squash',
      commitTitle: 'feat: add task panel tabs',
      commitMessage: 'squash commit body',
      expectedHeadSha: 'c0ffee1',
    });
    expect(result.success).toBe(true);
    expect(result.sha).toBe('deadbeef123');
  });

  it('adds PR comments', async () => {
    mockInvoke.mockResolvedValueOnce({
      id: 88,
      author: { login: 'reviewer', avatarUrl: '' },
      body: 'Nice PR!',
      createdAt: '2026-11-20T12:00:00Z',
      updatedAt: '2026-11-20T12:00:00Z',
      htmlUrl: 'https://github.com/acme/spacron/pull/8#issuecomment-88',
    });

    const comment = await addPullRequestComment('proj-1', 8, 'Nice PR!', '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_add_pr_comment', {
      projectId: 'proj-1',
      repoPath: '/repo',
      prNumber: 8,
      body: 'Nice PR!',
    });
    expect(comment.id).toBe(88);
  });

  it('submits a review against the commit that was looked at', async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    await submitPullRequestReview('proj-1', 8, 'REQUEST_CHANGES', { body: 'Add a test', headSha: 'c0ffee1', repoPath: '/repo' });
    expect(mockInvoke).toHaveBeenCalledWith('source_control_submit_pr_review', {
      projectId: 'proj-1', repoPath: '/repo', prNumber: 8, event: 'REQUEST_CHANGES', body: 'Add a test', headSha: 'c0ffee1',
    });
  });

  it('creates pull request', async () => {
    mockInvoke.mockResolvedValueOnce({
      id: 99,
      number: 12,
      title: 'feat: add compact pr button',
      body: 'fixes wrapping',
      state: 'open',
      headBranch: 'feat/compact-button',
      baseBranch: 'main',
      headSha: 'abc1234',
      isDraft: false,
      author: { login: 'octocat', avatarUrl: '' },
      labels: [],
      assignees: [],
      commentsCount: 0,
      createdAt: '2026-11-21T06:00:00Z',
      updatedAt: '2026-11-21T06:00:00Z',
      htmlUrl: 'https://github.com/acme/spacron/pull/12',
    });

    const pr = await createPullRequest('proj-1', {
      title: 'feat: add compact pr button',
      body: 'fixes wrapping',
      base: 'main',
      draft: false,
      repoPath: '/repo',
    });

    expect(mockInvoke).toHaveBeenCalledWith('source_control_create_pull_request', {
      projectId: 'proj-1',
      repoPath: '/repo',
      title: 'feat: add compact pr button',
      body: 'fixes wrapping',
      base: 'main',
      draft: false,
    });
    expect(pr.number).toBe(12);
    expect(pr.title).toBe('feat: add compact pr button');
  });

  it('lists workflow runs for GitHub Actions', async () => {
    mockInvoke.mockResolvedValueOnce([
      {
        id: 1001,
        name: 'CI',
        workflowId: 2001,
        headBranch: 'main',
        headSha: 'abc1234',
        status: 'completed',
        conclusion: 'success',
        event: 'push',
        url: 'https://github.com/acme/spacron/actions/runs/1001',
        htmlUrl: 'https://github.com/acme/spacron/actions/runs/1001',
        createdAt: '2026-11-21T06:00:00Z',
        updatedAt: '2026-11-21T06:05:00Z',
        runNumber: 42,
        runAttempt: 1,
        actor: { login: 'dev', avatarUrl: '' },
        displayTitle: 'build and test',
      },
    ]);

    const runs = await listWorkflowRuns('proj-1', {
      branch: 'main',
      statusFilter: 'completed',
      page: 1,
      repoPath: '/repo',
    });

    expect(mockInvoke).toHaveBeenCalledWith('source_control_list_workflow_runs', {
      projectId: 'proj-1',
      repoPath: '/repo',
      branch: 'main',
      statusFilter: 'completed',
      page: 1,
    });
    expect(runs).toHaveLength(1);
    expect(runs[0].runNumber).toBe(42);
    expect(runs[0].conclusion).toBe('success');
  });

  it('fetches workflow run jobs and steps', async () => {
    mockInvoke.mockResolvedValueOnce([
      {
        id: 501,
        runId: 1001,
        name: 'test',
        status: 'completed',
        conclusion: 'success',
        startedAt: '2026-11-21T06:01:00Z',
        completedAt: '2026-11-21T06:04:00Z',
        steps: [
          {
            name: 'Run vitest',
            status: 'completed',
            conclusion: 'success',
            number: 1,
            startedAt: '2026-11-21T06:01:10Z',
            completedAt: '2026-11-21T06:03:50Z',
          },
        ],
      },
    ]);

    const jobs = await getWorkflowRunJobs('proj-1', 1001, '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_get_workflow_run_jobs', {
      projectId: 'proj-1',
      repoPath: '/repo',
      runId: 1001,
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].steps).toHaveLength(1);
    expect(jobs[0].steps[0].name).toBe('Run vitest');
  });

  it('requests a log excerpt for a job in the selected repository', async () => {
    mockInvoke.mockResolvedValueOnce('Error: test command exited with code 1');
    const log = await getWorkflowJobLog('proj-1', 501, '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_get_workflow_job_log', {
      projectId: 'proj-1',
      repoPath: '/repo',
      jobId: 501,
    });
    expect(log).toBe('Error: test command exited with code 1');
  });

  it('triggers rerun and cancel workflow run', async () => {
    mockInvoke.mockResolvedValueOnce(undefined);
    await rerunWorkflow('proj-1', 1001, '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_rerun_workflow', {
      projectId: 'proj-1',
      repoPath: '/repo',
      runId: 1001,
    });

    mockInvoke.mockResolvedValueOnce(undefined);
    await cancelWorkflowRun('proj-1', 1001, '/repo');
    expect(mockInvoke).toHaveBeenCalledWith('source_control_cancel_workflow_run', {
      projectId: 'proj-1',
      repoPath: '/repo',
      runId: 1001,
    });
  });
});
