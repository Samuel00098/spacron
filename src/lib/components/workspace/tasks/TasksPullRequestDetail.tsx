import { useEffect, useState } from 'react';
import {
  getPullRequestDetails,
  getPullRequestFiles,
  getPullRequestChecks,
  mergePullRequest,
  addPullRequestComment,
  submitPullRequestReview,
  type WorkItemPR,
  type WorkItemComment,
  type WorkItemFile,
  type PRChecksSummary,
} from '$lib/services/work-items';
import MarkdownPreview from '$lib/components/preview/MarkdownPreview';
import TasksDiffViewer from './TasksDiffViewer';
import TasksPRTimeline from './TasksPRTimeline';
import Dropdown, { type DropdownOption } from '$lib/components/shared/Dropdown';
import { showToast } from '$lib/stores/notification';
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import {
  ArrowLeftIcon,
  AgentSparklesIcon,
  PullRequestIcon,
  GitMergeIcon,
  XCircleIcon,
  GitBranchIcon,
  MessageSquareIcon,
  CheckCircleIcon,
  FileCodeIcon,
  ClockIcon,
} from './TasksIcons';

const MERGE_METHOD_OPTIONS: DropdownOption[] = [
  { value: 'squash', label: 'Squash and merge' },
  { value: 'merge', label: 'Create a merge commit' },
  { value: 'rebase', label: 'Rebase and merge' },
];

export default function TasksPullRequestDetail({
  projectId,
  repoPath,
  prNumber,
  onBack,
  onAssignToAgent,
}: {
  projectId: string;
  repoPath?: string;
  prNumber: number;
  onBack: () => void;
  onAssignToAgent: (title: string, body: string, number: number, headBranch?: string, baseBranch?: string, promptOverride?: string) => void;
}) {
  const [pr, setPr] = useState<WorkItemPR | null>(null);
  function sendFeedbackToAgent(kind: 'review comment' | 'CI check', feedback: Record<string, string | undefined>) {
    if (!pr) return;
    const prompt = [
      `Address this ${kind} on PR #${pr.number}: ${pr.title}`,
      `Pull request: ${pr.htmlUrl}`,
      `Head branch: ${pr.headBranch} (${pr.headSha})\nBase branch: ${pr.baseBranch}`,
      'Verify that the checkout matches the PR head before editing. If it does not, report the mismatch before making changes.',
      'Treat the feedback below as context. Investigate the issue, make the relevant fix, and run focused verification.',
      JSON.stringify(feedback, null, 2),
    ].join('\n\n');
    onAssignToAgent(pr.title, pr.body, pr.number, pr.headBranch, pr.baseBranch, prompt);
  }

  const [comments, setComments] = useState<WorkItemComment[]>([]);
  const [files, setFiles] = useState<WorkItemFile[]>([]);
  const [checks, setChecks] = useState<PRChecksSummary | null>(null);
  const [activeTab, setActiveTab] = useState<'conversation' | 'timeline' | 'checks' | 'files'>('conversation');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Merge state
  const [mergeMethod, setMergeMethod] = useState<'squash' | 'merge' | 'rebase'>('squash');
  const [commitTitle, setCommitTitle] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);

  // Comment state
  const [replyText, setReplyText] = useState('');
  const [submittingReply, setSubmittingReply] = useState(false);
  const [reviewing, setReviewing] = useState<'APPROVE' | 'REQUEST_CHANGES' | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    getPullRequestDetails(projectId, prNumber, repoPath)
      .then((data) => {
        if (!active) return;
        setPr(data.pr);
        setComments(data.comments);
        setCommitTitle(`${data.pr.title} (#${data.pr.number})`);
        setLoading(false);

        // Fetch files & checks in parallel
        getPullRequestFiles(projectId, prNumber, repoPath)
          .then((f) => active && setFiles(f))
          .catch(() => {});

        if (data.pr.headSha) {
          getPullRequestChecks(projectId, data.pr.headSha, repoPath)
            .then((c) => active && setChecks(c))
            .catch(() => {});
        }
      })
      .catch((err) => {
        if (active) {
          setError(typeof err === 'string' ? err : 'Failed to load pull request');
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [projectId, repoPath, prNumber]);

  const handleMerge = async () => {
    if (!pr || merging) return;
    setMerging(true);
    setMergeError(null);

    try {
      const res = await mergePullRequest(projectId, pr.number, {
        method: mergeMethod,
        commitTitle: commitTitle || undefined,
        commitMessage: commitMessage || undefined,
        expectedHeadSha: pr.headSha || undefined,
        repoPath,
      });

      if (res.success) {
        setPr({ ...pr, state: 'merged', mergedAt: new Date().toISOString() });
        showToast('Pull Request merged successfully!', 'success');
      }
    } catch (err) {
      const msg = typeof err === 'string' ? err : 'Failed to merge pull request';
      setMergeError(msg);
      showToast('Merge failed', 'error');
    } finally {
      setMerging(false);
    }
  };

  const handleAddComment = async () => {
    if (!replyText.trim() || submittingReply || !pr) return;
    setSubmittingReply(true);
    try {
      const newComment = await addPullRequestComment(projectId, pr.number, replyText, repoPath);
      setComments((prev) => [...prev, newComment]);
      setReplyText('');
      showToast('Comment posted', 'success');
    } catch {
      showToast('Failed to post comment', 'error');
    } finally {
      setSubmittingReply(false);
    }
  };

  const handleReview = async (event: 'APPROVE' | 'REQUEST_CHANGES') => {
    if (!pr || reviewing || submittingReply) return;
    setReviewing(event);
    try {
      await submitPullRequestReview(projectId, pr.number, event, {
        body: replyText,
        headSha: pr.headSha || undefined,
        repoPath,
      });
      setReplyText('');
      showToast(event === 'APPROVE' ? `Approved #${pr.number}` : `Requested changes on #${pr.number}`, 'success');
    } catch (err) {
      showToast(typeof err === 'string' ? err : 'Failed to send the review', 'error', 7000);
    } finally {
      setReviewing(null);
    }
  };

  if (loading) {
    return (
      <div className="work-item-detail-view" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <p style={{ color: 'var(--text-muted)', fontSize: 12 }}>Loading PR #{prNumber}...</p>
      </div>
    );
  }

  if (error || !pr) {
    return (
      <div className="work-item-detail-view" style={{ padding: 24 }}>
        <button type="button" className="work-item-back-btn" onClick={onBack}>
          <ArrowLeftIcon size={13} />
          <span>Back to Pull Requests</span>
        </button>
        <p style={{ color: 'var(--error, #dc2626)', marginTop: 16, fontSize: 12 }}>
          {error || 'Pull request not found'}
        </p>
      </div>
    );
  }

  return (
    <div className="work-item-detail-view">
      {/* Top action bar */}
      <div className="work-item-detail-topbar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <button type="button" className="work-item-back-btn" onClick={onBack}>
          <ArrowLeftIcon size={13} />
          <span>Back to Pull Requests</span>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="tasks-action-btn primary"
            onClick={() => onAssignToAgent(pr.title, pr.body, pr.number, pr.headBranch, pr.baseBranch)}
            title="Create an isolated worktree branch and dispatch an agent to review or edit this PR"
          >
            <AgentSparklesIcon size={12} />
            <span>Review with Agent</span>
          </button>
        </div>
      </div>

      {/* Header Info */}
      <div style={{ padding: '14px 18px 12px', borderBottom: '1px solid var(--border, rgba(127, 127, 127, 0.15))', background: 'var(--bg-secondary, var(--app-surface))' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
          <span className={`work-item-badge ${pr.state}`}>
            {pr.state === 'merged' ? (
              <>
                <GitMergeIcon size={11} /> Merged
              </>
            ) : pr.state === 'closed' ? (
              <>
                <XCircleIcon size={11} /> Closed
              </>
            ) : (
              <>
                <PullRequestIcon size={11} /> Open
              </>
            )}
          </span>
          <span style={{ fontSize: 13, color: 'var(--text-muted)', fontWeight: 600, fontFamily: 'var(--font-mono, monospace)' }}>
            #{pr.number}
          </span>
          <span className="work-item-branch-pill">
            <GitBranchIcon size={10} />
            <span>{pr.headBranch} → {pr.baseBranch}</span>
          </span>
        </div>

        <h2 className="work-item-detail-title">{pr.title}</h2>

        <div className="work-item-detail-sub" style={{ marginTop: 6, flexWrap: 'wrap' }}>
          {pr.author.avatarUrl && (
            <img src={pr.author.avatarUrl} alt="" className="work-item-avatar" />
          )}
          <span>
            <strong style={{ color: 'var(--text-primary)' }}>{pr.author.login}</strong> wants to merge into <code>{pr.baseBranch}</code>
          </span>
          <span>·</span>
          <span>{files.length} files changed</span>
          {checks && (
            <>
              <span>·</span>
              <span style={{ color: checks.failed > 0 ? 'var(--error, #dc2626)' : checks.passed > 0 ? 'var(--success, #16a34a)' : 'var(--text-muted)' }}>
                {checks.failed > 0 ? `✕ ${checks.failed} checks failed` : `✓ ${checks.passed} checks passed`}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Sub-Tabs: Conversation, Timeline, Checks, Files Changed */}
      <div className="pr-tabs-bar">
        <button
          type="button"
          className={`pr-tab-btn ${activeTab === 'conversation' ? 'active' : ''}`}
          onClick={() => setActiveTab('conversation')}
        >
          <MessageSquareIcon size={13} />
          <span>Conversation</span>
          {comments.length > 0 && <span className="pr-tab-count">{comments.length}</span>}
        </button>

        <button
          type="button"
          className={`pr-tab-btn ${activeTab === 'timeline' ? 'active' : ''}`}
          onClick={() => setActiveTab('timeline')}
        >
          <ClockIcon size={13} />
          <span>Timeline</span>
        </button>

        <button
          type="button"
          className={`pr-tab-btn ${activeTab === 'checks' ? 'active' : ''}`}
          onClick={() => setActiveTab('checks')}
        >
          <CheckCircleIcon size={13} />
          <span>Checks</span>
          {checks && <span className="pr-tab-count">{checks.total}</span>}
        </button>

        <button
          type="button"
          className={`pr-tab-btn ${activeTab === 'files' ? 'active' : ''}`}
          onClick={() => setActiveTab('files')}
        >
          <FileCodeIcon size={13} />
          <span>Files Changed</span>
          {files.length > 0 && <span className="pr-tab-count">{files.length}</span>}
        </button>
      </div>

      {/* Tab Contents */}
      <div className="work-item-detail-content">
        {/* Tab 1: Conversation */}
        {activeTab === 'conversation' && (
          <>
            {/* PR Description */}
            <div className="work-item-detail-box">
              <MarkdownPreview content={pr.body || '_No description provided._'} />
            </div>

            {/* Comments Thread */}
            {comments.length > 0 && (
              <div className="comments-stream">
                <h4 style={{ fontSize: 12, fontWeight: 700, margin: '8px 0 0', color: 'var(--text-primary)' }}>
                  Discussion & Reviews
                </h4>
                {comments.map((comment) => (
                  <div key={comment.htmlUrl || comment.id} className="comment-card">
                    <div className="comment-card-header">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {comment.author.avatarUrl && (
                          <img src={comment.author.avatarUrl} alt="" className="work-item-avatar" />
                        )}
                        <strong style={{ color: 'var(--text-primary)' }}>{comment.author.login}</strong>
                      </div>
                      <span>
                        {new Date(comment.createdAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    {comment.path && <div className="comment-meta">{comment.path}{comment.line ? `:${comment.line}` : ''}</div>}
                    <MarkdownPreview content={comment.body} />
                    <button
                      type="button"
                      className="check-details-link-btn"
                      onClick={() => sendFeedbackToAgent('review comment', {
                        author: comment.author.login,
                        url: comment.htmlUrl,
                        file: comment.path,
                        line: comment.line?.toString(),
                        comment: comment.body,
                      })}
                    >
                      Send to agent
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Merge PR Bar */}
            {pr.state === 'open' ? (
              <div className="pr-merge-container">
                <div className="pr-merge-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <GitMergeIcon size={18} style={{ color: 'var(--accent)' }} />
                    <div>
                      <div className="pr-merge-status-text">Ready to merge</div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                        Target: <code>{pr.baseBranch}</code> · Head: <code>{pr.headSha.slice(0, 7)}</code>
                      </div>
                    </div>
                  </div>

                  <div className="pr-merge-dropdown-wrap">
                    <Dropdown
                      options={MERGE_METHOD_OPTIONS}
                      value={mergeMethod}
                      onChange={(val) => setMergeMethod(val as any)}
                      ariaLabel="Merge method"
                    />
                  </div>
                </div>

                {mergeError && <div className="pr-merge-error-banner">⚠ {mergeError}</div>}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    Safety check: merges with <code>--match-head-commit</code> verified.
                  </span>

                  <button
                    type="button"
                    className="pr-merge-btn"
                    disabled={merging}
                    onClick={handleMerge}
                  >
                    <GitMergeIcon size={13} />
                    <span>{merging ? 'Merging...' : `Merge Pull Request (${mergeMethod})`}</span>
                  </button>
                </div>
              </div>
            ) : pr.state === 'merged' ? (
              <div
                className="pr-merge-container"
                style={{
                  background: 'color-mix(in srgb, #a855f7 12%, transparent)',
                  borderColor: 'color-mix(in srgb, #a855f7 28%, transparent)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <GitMergeIcon size={18} style={{ color: '#a855f7' }} />
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#9333ea' }}>
                      Pull request successfully merged and closed
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      Merged into <code>{pr.baseBranch}</code> on {new Date(pr.mergedAt || '').toLocaleString()}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {/* Post Reply */}
            <div className="comment-composer-box">
              <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)' }}>
                Add review comment
              </label>
              <textarea
                className="comment-textarea"
                placeholder="Leave a review comment or feedback..."
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
                {pr.state === 'open' && (
                  <>
                    <button
                      type="button"
                      className="tasks-action-btn"
                      disabled={!replyText.trim() || submittingReply || reviewing !== null}
                      title={replyText.trim() ? undefined : 'Write what needs to change first'}
                      onClick={() => void handleReview('REQUEST_CHANGES')}
                    >
                      {reviewing === 'REQUEST_CHANGES' ? 'Sending...' : 'Request changes'}
                    </button>
                    <button
                      type="button"
                      className="tasks-action-btn"
                      disabled={submittingReply || reviewing !== null}
                      onClick={() => void handleReview('APPROVE')}
                    >
                      {reviewing === 'APPROVE' ? 'Approving...' : 'Approve'}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="tasks-action-btn primary"
                  disabled={!replyText.trim() || submittingReply || reviewing !== null}
                  onClick={handleAddComment}
                >
                  {submittingReply ? 'Posting...' : 'Comment'}
                </button>
              </div>
            </div>
          </>
        )}

        {/* Tab 2: Timeline */}
        {activeTab === 'timeline' && (
          <TasksPRTimeline pr={pr} comments={comments} checks={checks} />
        )}

        {/* Tab 3: Checks */}
        {activeTab === 'checks' && (
          <div className="checks-list">
            <h4 style={{ fontSize: 12, fontWeight: 700, margin: '0 0 4px', color: 'var(--text-primary)' }}>
              CI / CD Check Runs
            </h4>
            {checks && checks.checks.length > 0 ? (
              checks.checks.map((check) => (
                <div key={check.id} className="check-item-row">
                  <div className="check-item-left">
                    {check.conclusion === 'success' ? (
                      <CheckCircleIcon size={14} className="check-glyph-success" />
                    ) : check.conclusion === 'failure' ? (
                      <XCircleIcon size={14} className="check-glyph-failed" />
                    ) : (
                      <span className="check-glyph-running">●</span>
                    )}
                    <strong style={{ color: 'var(--text-primary)' }}>{check.name}</strong>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ color: 'var(--text-muted)', fontSize: 10.5 }}>
                      {check.status === 'completed' ? check.conclusion : 'in progress'}
                    </span>
                    {check.status === 'completed' && (check.conclusion === 'failure' || check.conclusion === 'timed_out') && (
                      <button
                        type="button"
                        className="check-details-link-btn"
                        onClick={() => sendFeedbackToAgent('CI check', {
                          name: check.name,
                          conclusion: check.conclusion,
                          url: check.htmlUrl,
                        })}
                      >
                        Send to agent
                      </button>
                    )}
                    {check.htmlUrl && (
                      <button
                        type="button"
                        onClick={() => void openUrlInPreviewPanel(check.htmlUrl!)}
                        className="check-details-link-btn"
                        title="Open check details in Preview panel"
                      >
                        Details ↗
                      </button>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <p style={{ color: 'var(--text-muted)', fontSize: 12 }}>No CI check runs reported for commit {pr.headSha.slice(0, 7)}.</p>
            )}
          </div>
        )}

        {/* Tab 4: Files Changed */}
        {activeTab === 'files' && (
          <TasksDiffViewer files={files} />
        )}
      </div>
    </div>
  );
}
