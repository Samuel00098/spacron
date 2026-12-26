import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '$lib/react/useStore';
import type { ChatThread } from '$lib/types/chat';
import { getThreadMessages, getThreadMessageSnapshot, setChatThreadPullRequest, setChatThreadSettled, setChatThreadWorktree, STANDALONE_CHAT_SCOPE } from '$lib/stores/chatThreads';
import {
  commitAndOpenPullRequest,
  createThreadWorktree,
  enablePullRequestAutoMerge,
  readPullRequestState,
  settleMergedCheckout,
  renameThreadBranchFromRequest,
  threadWorktreeLabel,
  removeThreadWorktree,
  shipSummary,
  toThreadPullRequest,
} from '$lib/services/thread-worktree';

/**
 * The per-thread worktree control: give this thread its own checkout, then ship
 * it with one button.
 *
 * Everything here is scoped to one thread on purpose. Two threads sharing a
 * working tree is what makes parallel agent work overwrite itself, so the
 * worktree is bound to the thread rather than to the project or the app.
 */

type Busy = 'creating' | 'shipping' | 'leaving' | 'automerge' | null;

const PR_POLL_MS = 30_000;

export default function ThreadWorktreeBar({ thread, projectId }: { thread: ChatThread; projectId: string }) {
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // A checkout made before the thread had a name or a request starts with a
  // placeholder branch; once the first message arrives, name it after that.
  const messages = useStore(useMemo(() => getThreadMessages(thread.id), [thread.id]));
  const renameTried = useRef<string | null>(null);
  const currentWorktree = thread.worktree ?? null;
  useEffect(() => {
    if (!currentWorktree || !projectId || renameTried.current === currentWorktree.path) return;
    if (!messages.some((m) => m.role === 'user' && m.text.trim())) return;
    renameTried.current = currentWorktree.path;
    void renameThreadBranchFromRequest(projectId, currentWorktree, messages).then((updated) => {
      if (updated) setChatThreadWorktree(thread.id, updated);
    });
  }, [currentWorktree, messages, projectId, thread.id]);

  // Once a PR is open, watch it. When GitHub reports it merged, retire the
  // checkout and branch and settle the thread, so "merged" ends the job without
  // a manual cleanup. Stops on merge, close, or the first failed lookup (for
  // example no GitHub sign-in) rather than retrying a request that cannot work.
  const prNumber = thread.pullRequest?.number ?? null;
  const prMergedAt = thread.pullRequest?.mergedAt ?? null;
  const watchPath = currentWorktree?.path ?? null;
  useEffect(() => {
    if (!projectId || !prNumber || prMergedAt || !watchPath || !currentWorktree) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = async () => {
      try {
        const live = await readPullRequestState({ projectId, repoPath: watchPath, prNumber });
        if (cancelled) return;
        if (live.state === 'merged') {
          const retired = await settleMergedCheckout(projectId, currentWorktree, live);
          if (cancelled) return;
          const current = thread.pullRequest;
          if (current) setChatThreadPullRequest(thread.id, { ...current, mergedAt: Date.now() });
          if (retired) {
            setChatThreadWorktree(thread.id, null);
            setChatThreadSettled(thread.id, true);
            setNote(`PR #${prNumber} merged. Removed ${currentWorktree.branch} and settled this thread.`);
          } else {
            setNote(`PR #${prNumber} merged. The checkout was kept because it has changes newer than the merge.`);
          }
          return;
        }
        if (live.state === 'closed') {
          setNote(`PR #${prNumber} was closed without merging.`);
          return;
        }
        timer = setTimeout(() => void check(), PR_POLL_MS);
      } catch {
        // Not signed in or offline: stop quietly; the next mount tries again.
      }
    };
    void check();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, prNumber, prMergedAt, watchPath, thread.id]);

  // A standalone conversation has no repository to isolate.
  if (!projectId || projectId === STANDALONE_CHAT_SCOPE) return null;

  const worktree = thread.worktree ?? null;
  const pullRequest = thread.pullRequest ?? null;
  // Switching cwd while a turn is streaming would leave half the work in the
  // old tree, so structural changes wait for the turn to end.
  const working = thread.status === 'working';
  const locked = working || busy !== null;

  const isolate = async () => {
    setBusy('creating');
    setError(null);
    setNote(null);
    try {
      const created = await createThreadWorktree({
        projectId,
        threadId: thread.id,
        title: threadWorktreeLabel(thread.title, getThreadMessageSnapshot(thread.id)),
      });
      setChatThreadWorktree(thread.id, created);
      setNote(`Working in ${created.branch}. Every new turn runs in that checkout.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const ship = async () => {
    if (!worktree) return;
    setBusy('shipping');
    setError(null);
    setNote(null);
    try {
      const result = await commitAndOpenPullRequest({
        projectId,
        threadId: thread.id,
        repoPath: worktree.path,
        title: thread.title,
        base: worktree.baseBranch,
      });
      setChatThreadPullRequest(thread.id, toThreadPullRequest(result));
      const summary = shipSummary(result);
      setNote(`${summary.headline} — ${summary.detail}`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const turnOnAutoMerge = async () => {
    if (!worktree || !pullRequest?.number) return;
    setBusy('automerge');
    setError(null);
    setNote(null);
    try {
      const result = await enablePullRequestAutoMerge({
        projectId,
        repoPath: worktree.path,
        prNumber: pullRequest.number,
      });
      setChatThreadPullRequest(thread.id, { ...pullRequest, autoMerge: result.enabled || pullRequest.autoMerge });
      setNote(result.message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const leave = async () => {
    if (!worktree) return;
    // A shared project worktree belongs to the sidebar, not to this thread:
    // other agents may be working in it, so leaving only detaches the thread.
    if (worktree.shared) {
      setChatThreadWorktree(thread.id, null);
      setChatThreadPullRequest(thread.id, null);
      setError(null);
      setNote('This thread now works in the project root. The worktree is still there for its other agents.');
      return;
    }
    setBusy('leaving');
    setError(null);
    setNote(null);
    try {
      const removed = await removeThreadWorktree(projectId, worktree);
      if (!removed) {
        setError(`Could not remove the checkout at ${worktree.path}. Commit or discard its changes first.`);
        return;
      }
      setChatThreadWorktree(thread.id, null);
      setChatThreadPullRequest(thread.id, null);
      setNote(`Left the isolated checkout. Branch ${worktree.branch} was kept.`);
    } finally {
      setBusy(null);
    }
  };

  const status = busy === 'creating'
    ? 'Creating the checkout…'
    : busy === 'shipping'
      ? 'Committing, pushing and opening the pull request…'
      : busy === 'leaving'
        ? 'Removing the checkout…'
        : busy === 'automerge'
          ? 'Asking GitHub to merge when checks pass…'
          : null;

  return (
    <div className="thread-worktree-bar" role="group" aria-label="Thread checkout">
      {!worktree ? (
        <>
          <button
            type="button"
            className="thread-worktree-action"
            onClick={() => void isolate()}
            disabled={locked}
            title={working
              ? 'Finish the running turn first: switching checkouts mid-turn would split the work.'
              : 'Give this thread its own git worktree and branch, so it never collides with another thread'}
          >
            {busy === 'creating' ? 'Isolating…' : '⑂ Work in its own worktree'}
          </button>
          <span className="thread-worktree-hint">Parallel threads stop overwriting each other.</span>
        </>
      ) : (
        <>
          <span className="thread-worktree-chip" title={`${worktree.path}\nForked from ${worktree.baseBranch}`}>
            ⑂ {worktree.branch}
          </span>
          <button
            type="button"
            className="thread-worktree-ship"
            onClick={() => void ship()}
            disabled={locked}
            title={working ? 'Finish the running turn first.' : 'Commit everything, push the branch and open a pull request'}
          >
            {busy === 'shipping' ? 'Shipping…' : 'Commit & open PR'}
          </button>
          {pullRequest?.url ? (
            <a
              className="thread-worktree-link"
              href={pullRequest.url}
              target="_blank"
              rel="noreferrer noopener"
            >
              {pullRequest.number ? `PR #${pullRequest.number}` : 'Pull request'}
            </a>
          ) : pullRequest?.compareUrl ? (
            <a
              className="thread-worktree-link"
              href={pullRequest.compareUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              Open PR on GitHub
            </a>
          ) : null}
          {pullRequest?.number && !pullRequest.mergedAt && (
            <button
              type="button"
              className="thread-worktree-action"
              onClick={() => void turnOnAutoMerge()}
              disabled={locked || pullRequest.autoMerge === true}
              title={pullRequest.autoMerge
                ? 'GitHub will merge this pull request once its checks pass'
                : 'Let GitHub merge this pull request as soon as its checks pass (squash). Needs "Allow auto-merge" on the repository.'}
            >
              {busy === 'automerge' ? 'Turning on…' : pullRequest.autoMerge ? 'Auto-merge on' : 'Auto-merge'}
            </button>
          )}
          <button
            type="button"
            className="thread-worktree-action subtle"
            onClick={() => void leave()}
            disabled={locked}
            title={worktree.shared
              ? 'Move this thread back to the project root. The worktree itself stays.'
              : 'Remove this checkout but keep its branch'}
          >
            {busy === 'leaving' ? 'Leaving…' : 'Leave worktree'}
          </button>
        </>
      )}
      {pullRequest?.mergedAt && (
        <span className="thread-worktree-chip merged" title="GitHub reports this pull request as merged">
          ✓ Merged{pullRequest.number ? ` · PR #${pullRequest.number}` : ''}
        </span>
      )}
      {status && <span className="thread-worktree-status" role="status">{status}</span>}
      {note && !error && <span className="thread-worktree-note" role="status">{note}</span>}
      {error && <span className="thread-worktree-error" role="alert">{error}</span>}
    </div>
  );
}
