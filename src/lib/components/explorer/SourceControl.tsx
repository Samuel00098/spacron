import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { activeProject, activeProjectId } from '$lib/stores/workspace';
import { openFile } from '$lib/stores/editor';
import { showToast } from '$lib/stores/notification';
import { openUrlInPreviewPanel } from '$lib/stores/preview';
import FileIcon from './FileIcon.tsx';
import AgentChangesList from '../orchestrator/AgentChangesList';
import {
  branchInfo,
  checkoutBranch,
  createBranch,
  deleteBranch,
  refreshBranches,
} from '$lib/stores/gitBranch';
import type { GitBranchInfo } from '$lib/stores/zustand/gitBranch';
import {
  aiProvider,
  currentAiModel,
  getProviderBaseUrl,
  getProviderDef,
  isLocalProvider,
} from '$lib/stores/settings';
import { isProviderApiKeyConfiguredLocal } from '$lib/services/ai-keychain';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import { createGithubRepo } from '$lib/services/github';
import { useGithubSignIn } from '$lib/react/useGithubSignIn';
import { useStore } from '$lib/react/useStore';
import { useGitStatusCache, gitStatusCacheKey, type GitStatusData as GitStatus, type GitLogEntry } from '$lib/stores/zustand/gitStatus';
import { cleanupStaleWorktrees } from '$lib/stores/orchestrator';
import { getAgentRoster } from '$lib/stores/runs';
import { allProjectSettings, getProjectConfig, projectConfigFor, DEFAULT_SOURCE_CONTROL_SETTINGS } from '$lib/stores/projectSettings';
import { refreshProjectWorktrees, worktreesByProject } from '$lib/stores/projectWorktrees';
import { clearViewedWorktree, setViewedWorktree, viewedWorktreeByProject } from '$lib/stores/worktreeView';
import { chatDiffReview, type ChatDiffRequest } from '$lib/stores/chatDiffReview';
import { deleteProjectWorktree } from '$lib/services/project-worktrees';
import { get } from '$lib/stores/storeCompat';
import { openRightSidebar, openSettings, setRightSidebarTab, setSidebarTab } from '$lib/stores/layout';
import { IssueIcon } from '../workspace/tasks/TasksIcons';
import ConfirmDialog from '$lib/components/shared/ConfirmDialog';
import HunkDiffView from '../review/HunkDiffView.tsx';
import InlineCodeDiff from '../review/InlineCodeDiff.tsx';
import { listChatTrees, type ChatTree } from '../workspace/chatWorkspace';
import { findBranchWorktree, openChatInWorktree } from './branchWorktreeChat';
import './SourceControl.css';

type FileKind = 'modified' | 'added' | 'deleted' | 'untracked' | 'conflicted';
type DiffViewMode = 'inline' | 'split' | 'hunks';

const graphColors = ['#22d3ee', '#a78bfa', '#fb7185', '#34d399', '#fbbf24', '#60a5fa', '#f472b6'];

/**
 * How long the commit box is left alone after you touch it.
 *
 * `fetchStatus` auto-suggests a message whenever the box is empty, and it runs
 * on a 15s tick *and* on every `fs-change` for the project root — which in an
 * app where several agents share one working tree fires more or less
 * continuously. Clearing the suggestion to write your own therefore raced the
 * next refresh, which refilled it under the cursor before you had typed a word.
 *
 * Touching the box opens this window: no auto-suggestion lands while it is
 * open, and each further keystroke pushes it out again.
 */
const COMMIT_MESSAGE_GRACE_MS = 120_000;

function getGraphColor(idx: number) {
  return graphColors[idx % graphColors.length];
}

function splitFilePath(filePath: string): { name: string; dir: string } {
  const normalized = filePath.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash === -1) return { name: normalized, dir: '' };
  return {
    name: normalized.slice(lastSlash + 1),
    dir: normalized.slice(0, lastSlash),
  };
}

function normalizePathKey(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function toRepoRelativePath(rawPath: string, repoRoot: string): string {
  const normRaw = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const normRoot = repoRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  if (normRoot && normRaw.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
    return normRaw.slice(normRoot.length + 1);
  }
  return normRaw;
}

function Spinner({ size = 12 }: { size?: number }) {
  return (
    <svg className="spin" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
      <polyline points="21 3 21 8 16 8" />
    </svg>
  );
}

function BranchIcon({ className }: { className?: string }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 01-9 9" />
    </svg>
  );
}

export default function SourceControl({ onOpenIssues }: { onOpenIssues: () => void }) {
  const project = useStore(activeProject);
  const projectId = useStore(activeProjectId);
  const branches = useStore(branchInfo);
  const allWorktrees = useStore(worktreesByProject);
  const allViewedWorktrees = useStore(viewedWorktreeByProject);
  const chatReview = useStore(chatDiffReview);
  const viewedWorktree = projectId ? allViewedWorktrees[projectId] ?? null : null;
  const activeRepoPath = viewedWorktree?.path ?? null;
  const statusCacheKey = projectId ? gitStatusCacheKey(projectId, activeRepoPath) : null;
  const provider = useStore(aiProvider);
  const model = useStore(currentAiModel);
  const github = useGithubSignIn();

  // Read git status/history from the persistent per-project (and per-worktree)
  // cache so reopening the panel or switching worktrees shows the right state.
  const gitStatus = useGitStatusCache((s) => (statusCacheKey ? s.statusByProject[statusCacheKey] ?? null : null));
  const gitHistory = useGitStatusCache((s) => (statusCacheKey ? s.historyByProject[statusCacheKey] ?? null : null));
  const [isFetchingStatus, setIsFetchingStatus] = useState(false);
  const [isFetchingHistory, setIsFetchingHistory] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [isCommitting, setIsCommitting] = useState(false);
  const [isPushing, setIsPushing] = useState(false);
  const [isPulling, setIsPulling] = useState(false);
  const [isGeneratingMsg, setIsGeneratingMsg] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'changes' | 'commits'>('changes');
  const [diffMode, setDiffMode] = useState<DiffViewMode>(() => {
    const saved = localStorage.getItem('spacron_diff_mode');
    if (saved === 'split' || saved === 'hunks') return saved;
    return 'inline';
  });
  const [wrapLines, setWrapLines] = useState<boolean>(() => localStorage.getItem('spacron_diff_wrap') !== '0');
  const [diffRefreshKey, setDiffRefreshKey] = useState(0);
  const [isCommittingAndPushing, setIsCommittingAndPushing] = useState(false);

  useEffect(() => {
    localStorage.setItem('spacron_diff_mode', diffMode);
  }, [diffMode]);

  useEffect(() => {
    localStorage.setItem('spacron_diff_wrap', wrapLines ? '1' : '0');
  }, [wrapLines]);

  const [publishOpen, setPublishOpen] = useState(false);
  const [publishName, setPublishName] = useState('');
  const [publishDesc, setPublishDesc] = useState('');
  const [publishPrivate, setPublishPrivate] = useState(true);
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishCopied, setPublishCopied] = useState(false);

  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [knownFiles, setKnownFiles] = useState<Set<string>>(new Set());
  // Paths the git INDEX actually holds something for — independent of the
  // checkbox selection above, which only decides what the next Commit click
  // will do. Populated from `workspace_git_staged_paths`, never inferred.
  const [stagedPaths, setStagedPaths] = useState<Set<string>>(new Set());
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(new Set());
  const [commitOpen, setCommitOpen] = useState(false);
  const [stagingBusy, setStagingBusy] = useState<Set<string>>(new Set());
  const [amendMode, setAmendMode] = useState(false);
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const [newBranchMode, setNewBranchMode] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [newBranchFrom, setNewBranchFrom] = useState('');
  const [branchSearch, setBranchSearch] = useState('');
  const [deleteConfirmBranch, setDeleteConfirmBranch] = useState<string | null>(null);
  const [forceDeleteBranch, setForceDeleteBranch] = useState<string | null>(null);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [pendingDiscardFile, setPendingDiscardFile] = useState<string | null>(null);
  const [chatTrees, setChatTrees] = useState<ChatTree[]>([]);

  const roster = useMemo(() => getAgentRoster(), []);
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const refreshGenerationRef = useRef(0);
  const statusRequestGenerationRef = useRef(0);
  const historyRequestGenerationRef = useRef(0);
  const refreshInFlightRef = useRef(false);
  const commitInFlightRef = useRef(false);
  const refreshQueuedSilentRef = useRef(false);
  const dirtyWhileHiddenRef = useRef(false);
  const silentRefreshTimerRef = useRef<number | null>(null);
  const projectRef = useRef(project);
  const projectIdRef = useRef(projectId);
  const activeRepoPathRef = useRef<string | null>(activeRepoPath);
  const viewedWorktreeRef = useRef(viewedWorktree);
  const lastMainBranchRef = useRef<string | null>(null);
  const branchesRef = useRef<GitBranchInfo | null>(branches);
  const providerRef = useRef(provider);
  const modelRef = useRef(model);
  const commitMessageRef = useRef(commitMessage);
  // Grace window state (see COMMIT_MESSAGE_GRACE_MS). `until` is 0 when no
  // window is open; `restore` holds the message to put back if the window
  // lapses on an empty box.
  const commitGraceUntilRef = useRef(0);
  const commitGraceRestoreRef = useRef('');
  const commitGraceTimerRef = useRef<number | null>(null);
  const selectedFilesRef = useRef(selectedFiles);
  const knownFilesRef = useRef(knownFiles);
  const stagedPathsRef = useRef(stagedPaths);
  const lastHandledReviewRef = useRef<ChatDiffRequest | null>(null);
  const pendingExpandPathRef = useRef<string | null>(null);

  projectRef.current = project;
  projectIdRef.current = projectId;
  activeRepoPathRef.current = activeRepoPath;
  viewedWorktreeRef.current = viewedWorktree;
  if (!viewedWorktree && branches?.current) {
    lastMainBranchRef.current = branches.current;
  }
  branchesRef.current = branches;
  providerRef.current = provider;
  modelRef.current = model;
  commitMessageRef.current = commitMessage;
  selectedFilesRef.current = selectedFiles;
  knownFilesRef.current = knownFiles;
  stagedPathsRef.current = stagedPaths;

  const notAGitRepo = !!errorMsg && errorMsg.toLowerCase().includes('not a git repository');
  const needsPublish = notAGitRepo || (!!branches && branches.has_remote === false);
  const allChangedFiles = useMemo(
    () => (gitStatus ? [...gitStatus.modified, ...gitStatus.added, ...gitStatus.deleted, ...gitStatus.untracked] : []),
    [gitStatus],
  );
  const selectedCount = useMemo(
    () => allChangedFiles.filter((file) => selectedFiles.has(file)).length,
    [allChangedFiles, selectedFiles],
  );
  const allSelected = allChangedFiles.length > 0 && selectedCount === allChangedFiles.length;
  // Conflicted paths are deliberately absent from `allChangedFiles` — the
  // per-file stage button refuses them too, because staging a file with conflict
  // markers still in it marks the conflict resolved.
  const allStaged = allChangedFiles.length > 0 && allChangedFiles.every((file) => stagedPaths.has(file));
  const stageAllBusy = allChangedFiles.some((file) => stagingBusy.has(file));
  const aheadCount = branches?.ahead ?? 0;
  const behindCount = branches?.behind ?? 0;
  const isUnpublished = !!branches && branches.has_remote && branches.upstream === null;
  const hasUnpushed = aheadCount > 0 || isUnpublished;
  const totalChanges = gitStatus
    ? gitStatus.modified.length + gitStatus.added.length + gitStatus.deleted.length + gitStatus.untracked.length + (gitStatus.conflicted?.length ?? 0)
    : 0;
  const allListedFiles = useMemo(
    () => (gitStatus ? [...(gitStatus.conflicted ?? []), ...gitStatus.modified, ...gitStatus.added, ...gitStatus.deleted, ...gitStatus.untracked] : []),
    [gitStatus],
  );
  const allExpanded = allListedFiles.length > 0 && allListedFiles.every((file) => expandedFiles.has(file));
  const totalAdditions = gitStatus?.total_additions ?? 0;
  const totalDeletions = gitStatus?.total_deletions ?? 0;
  const totalCommits = useMemo(
    () => (gitHistory ? gitHistory.filter((entry) => Boolean(entry.hash)).length : 0),
    [gitHistory],
  );

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = selectedCount > 0 && !allSelected;
    }
  }, [allSelected, selectedCount]);

  useEffect(() => {
    // The cache is project-keyed, but these transient controls are not. Reset
    // them before the new project's refresh completes so a commit selection,
    // staged-path marker, or publish dialog cannot appear under another repo.
    refreshGenerationRef.current += 1;
    statusRequestGenerationRef.current += 1;
    historyRequestGenerationRef.current += 1;
    refreshInFlightRef.current = false;
    refreshQueuedSilentRef.current = false;
    if (projectId) {
      // Don't clear the cached status/history — keep showing the last-known
      // state while a background refresh runs, so the panel never flashes empty.
      setErrorMsg(null);
      setBranchPickerOpen(false);
      setNewBranchMode(false);
      setDeleteConfirmBranch(null);
      setBranchError(null);
      setCommitMessage('');
      setCommitOpen(false);
      setAmendMode(false);
      clearCommitGrace();
      setSelectedFiles(new Set());
      setKnownFiles(new Set());
      setStagedPaths(new Set());
      setStagingBusy(new Set());
      setExpandedFiles(pendingExpandPathRef.current ? new Set([pendingExpandPathRef.current]) : new Set());
      setPublishOpen(false);
      setPublishName('');
      setPublishDesc('');
      setPublishError(null);
      setPublishCopied(false);
      void refreshAll();
      void refreshBranches(projectId, activeRepoPath);
      if (projectRef.current) {
        void refreshWorktreeLists(projectId, projectRef.current.root_path);
      }
    } else {
      setChatTrees([]);
      setExpandedFiles(new Set());
      setCommitOpen(false);
      setSelectedFiles(new Set());
      setKnownFiles(new Set());
      setStagedPaths(new Set());
      setStagingBusy(new Set());
      setErrorMsg(null);
    }
  }, [projectId, activeRepoPath]);

  // When the user clicks "View changes" or "Open in diff view" from a project
  // chat, switch into that chat's worktree (if any) and expand the target file.
  useEffect(() => {
    if (!chatReview || !project) return;
    if (chatReview.kind === 'turn' && chatReview.standalone) return;
    if (chatReview.kind === 'working-tree' && chatReview.projectId !== project.id) return;
    if (lastHandledReviewRef.current === chatReview) return;
    lastHandledReviewRef.current = chatReview;

    setActiveTab('changes');

    const requestedRepo = chatReview.repoPath ?? null;
    const isLinkedWorktree = Boolean(
      requestedRepo && normalizePathKey(requestedRepo) !== normalizePathKey(project.root_path),
    );
    const effectiveRoot = isLinkedWorktree && requestedRepo ? requestedRepo : project.root_path;

    const rawTarget = chatReview.kind === 'turn'
      ? chatReview.initialPath
      : chatReview.files[0]?.path ?? null;
    const targetRel = rawTarget ? toRepoRelativePath(rawTarget, effectiveRoot) : null;
    pendingExpandPathRef.current = targetRel;

    if (isLinkedWorktree && requestedRepo) {
      const currentViewed = viewedWorktreeRef.current;
      const alreadyViewing = currentViewed && normalizePathKey(currentViewed.path) === normalizePathKey(requestedRepo);
      if (!alreadyViewing) {
        const knownWt = (allWorktrees[project.id] ?? []).find(
          (wt) => normalizePathKey(wt.path) === normalizePathKey(requestedRepo),
        );
        const branch =
          chatReview.branch?.trim() ||
          knownWt?.branch?.trim() ||
          requestedRepo.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ||
          'worktree';
        setViewedWorktree(project.id, { path: requestedRepo, branch });
        return;
      }
    } else if (chatReview.kind === 'working-tree' && !isLinkedWorktree && viewedWorktreeRef.current) {
      clearViewedWorktree(project.id);
      return;
    }

    if (targetRel) {
      setExpandedFiles((current) => {
        if (current.has(targetRel)) return current;
        const next = new Set(current);
        next.add(targetRel);
        return next;
      });
    }
  }, [chatReview, project, allWorktrees]);

  // Reconcile pending file expansion once the file list for the target repo loads.
  useEffect(() => {
    const pending = pendingExpandPathRef.current;
    if (!pending || allListedFiles.length === 0) return;
    const normPending = normalizePathKey(pending);
    const match =
      allListedFiles.find((file) => normalizePathKey(file) === normPending) ??
      allListedFiles.find((file) => normPending.endsWith(`/${normalizePathKey(file)}`));
    if (!match) return;
    pendingExpandPathRef.current = null;
    setExpandedFiles((current) => {
      if (current.has(match)) return current;
      const next = new Set(current);
      next.add(match);
      return next;
    });
  }, [allListedFiles]);

  useEffect(() => {
    if (!project) return;
    const root = activeRepoPath ?? project.root_path;
    const watchingWorktree = Boolean(activeRepoPath && activeRepoPath !== project.root_path);
    if (watchingWorktree) {
      void invoke('start_fs_watch', { path: root }).catch(() => {});
    }
    const scheduleSilentRefresh = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        dirtyWhileHiddenRef.current = true;
        return;
      }
      if (silentRefreshTimerRef.current !== null) {
        window.clearTimeout(silentRefreshTimerRef.current);
      }
      silentRefreshTimerRef.current = window.setTimeout(() => {
        silentRefreshTimerRef.current = null;
        if (typeof document === 'undefined' || !document.hidden) {
          void refreshAll(true);
        } else {
          dirtyWhileHiddenRef.current = true;
        }
      }, 400);
    };
    const onVisibility = () => {
      if (!document.hidden && dirtyWhileHiddenRef.current) {
        dirtyWhileHiddenRef.current = false;
        void refreshAll(true);
      }
    };
    const unlisten = listen<string>('fs-change', (event) => {
      if (event.payload === root) {
        scheduleSilentRefresh();
      }
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      if (silentRefreshTimerRef.current !== null) {
        window.clearTimeout(silentRefreshTimerRef.current);
        silentRefreshTimerRef.current = null;
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (watchingWorktree) {
        void invoke('stop_fs_watch', { path: root }).catch(() => {});
      }
      void unlisten.then((fn) => fn());
    };
  }, [project, activeRepoPath]);

  useEffect(() => {
    if (!branchPickerOpen || !project) return;
    void refreshBranches(project.id, activeRepoPath);
    void refreshWorktreeLists(project.id, project.root_path);
  }, [branchPickerOpen, project, activeRepoPath]);

  useEffect(() => {
    if (!projectId) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        dirtyWhileHiddenRef.current = true;
        return;
      }
      void refreshAll(true);
    }, 15000);
    return () => clearInterval(interval);
  }, [projectId]);

  useEffect(() => () => clearCommitGrace(), []);

  /** Tear the window down without restoring anything. */
  function clearCommitGrace() {
    if (commitGraceTimerRef.current !== null) {
      window.clearTimeout(commitGraceTimerRef.current);
      commitGraceTimerRef.current = null;
    }
    commitGraceUntilRef.current = 0;
    commitGraceRestoreRef.current = '';
  }

  /**
   * Claim the commit box for the user for the next two minutes.
   *
   * Called whenever they touch it — focus or keystroke. The first touch of a
   * fresh window records whatever was in the box (the auto-suggestion they are
   * about to clear); later keystrokes only extend the window, so a half-typed
   * draft never displaces the thing we'd restore. When the window lapses on a
   * still-empty box the remembered message goes back in and the user is
   * nudged, which also re-arms the normal auto-suggestion.
   */
  function armCommitGrace(current: string) {
    const windowOpen = Date.now() < commitGraceUntilRef.current;
    if (!windowOpen && current.trim()) commitGraceRestoreRef.current = current;

    commitGraceUntilRef.current = Date.now() + COMMIT_MESSAGE_GRACE_MS;
    if (commitGraceTimerRef.current !== null) window.clearTimeout(commitGraceTimerRef.current);
    commitGraceTimerRef.current = window.setTimeout(() => {
      commitGraceTimerRef.current = null;
      commitGraceUntilRef.current = 0;
      // They wrote something — leave it be; the auto-fill skips a non-empty box.
      if (commitMessageRef.current.trim()) return;
      const restored = commitGraceRestoreRef.current;
      commitGraceRestoreRef.current = '';
      if (!restored) return;
      setCommitMessage(restored);
      commitMessageRef.current = restored;
      showToast('No commit message typed, so the previous one is back.', 'info');
    }, COMMIT_MESSAGE_GRACE_MS);
  }

  function toggleFile(file: string) {
    setSelectedFiles((current) => {
      const next = new Set(current);
      if (next.has(file)) next.delete(file);
      else next.add(file);
      return next;
    });
  }

  function toggleAllFiles() {
    setSelectedFiles(allSelected ? new Set() : new Set(allChangedFiles));
  }

  /**
   * One click to put every change in the index, and one to take it all back out.
   *
   * Still explicit-path staging — it expands to `git add -- <every listed path>`,
   * never `git add -A`. The distinction matters here specifically: `-A` also
   * sweeps up paths git found that this panel isn't showing, which in an app
   * where several agents share one working tree means another agent's in-flight
   * edits land in your commit. See `.spacron/memory/source-control-panel-layout.md`.
   *
   * Selection is kept in step so the Commit button agrees with what you just did.
   */
  function toggleStageAll() {
    if (allChangedFiles.length === 0) return;
    if (allStaged) {
      setSelectedFiles(new Set());
      void unstagePaths(allChangedFiles);
    } else {
      setSelectedFiles(new Set(allChangedFiles));
      void stagePaths(allChangedFiles.filter((file) => !stagedPaths.has(file)));
    }
  }

  async function openPublish() {
    setPublishError(null);
    const base = (projectRef.current?.name ?? '').trim();
    setPublishName(base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'my-project');
    setPublishOpen(true);
  }

  async function doPublish() {
    const id = projectIdRef.current;
    const name = publishName.trim();
    if (!id || !name) return;

    setPublishError(null);
    setIsPublishing(true);
    try {
      if (!github.identity) {
        setPublishError('Sign in to GitHub first. The form above shows the sign-in options.');
        return;
      }

      const result = await createGithubRepo(id, name, publishDesc.trim(), publishPrivate);
      showToast(
        result.pushed ? `Published to ${result.full_name}!` : `Created ${result.full_name}. Commit some files, then push.`,
        'success',
      );
      setPublishOpen(false);
      setPublishDesc('');
      if (result.html_url) {
        openUrlInPreviewPanel(result.html_url);
      }
      await refreshAll();
    } catch (err) {
      setPublishError(String(err));
    } finally {
      setIsPublishing(false);
    }
  }

  async function refreshWorktreeLists(id: string, rootPath: string) {
    const [, trees] = await Promise.all([
      refreshProjectWorktrees(id, rootPath).catch(() => []),
      listChatTrees(id).catch(() => [] as ChatTree[]),
    ]);
    if (projectIdRef.current === id) {
      setChatTrees(trees);
    }
  }

  async function refreshAll(silent = false, waitForHistoryAndBranches = true) {
    if (silent && refreshInFlightRef.current) {
      refreshQueuedSilentRef.current = true;
      return;
    }
    const generation = ++refreshGenerationRef.current;
    setErrorMsg(null);
    const id = projectIdRef.current;
    const rootPath = projectRef.current?.root_path;
    refreshInFlightRef.current = true;
    const changes = Promise.all([fetchStatus(generation, silent), fetchStagedPaths(generation)]);
    const refresh = Promise.allSettled([
      changes,
      fetchHistory(generation, silent),
      id ? refreshBranches(id, activeRepoPathRef.current) : Promise.resolve(),
      !silent && id && rootPath ? refreshWorktreeLists(id, rootPath) : Promise.resolve(),
    ]).then(() => {
      if (generation !== refreshGenerationRef.current) return;
      refreshInFlightRef.current = false;
      if (refreshQueuedSilentRef.current) {
        refreshQueuedSilentRef.current = false;
        if (typeof document === 'undefined' || !document.hidden) {
          void refreshAll(true);
        } else {
          dirtyWhileHiddenRef.current = true;
        }
      }
    });
    await (waitForHistoryAndBranches ? refresh : changes);
  }

  async function fetchStagedPaths(generation: number) {
    const id = projectIdRef.current;
    if (!id) return;
    const repoPath = activeRepoPathRef.current;
    try {
      const paths = await invoke<string[]>('workspace_git_staged_paths', { projectId: id, repoPath });
      if (generation !== refreshGenerationRef.current) return;
      setStagedPaths(new Set(paths));
    } catch (err) {
      if (generation !== refreshGenerationRef.current) return;
      console.error('Failed to get staged paths:', err);
    }
  }

  /** Explicit-path staging only — this is what replaces `git add -A`. */
  async function stagePaths(paths: string[]) {
    const id = projectIdRef.current;
    if (!id || paths.length === 0) return;
    const repoPath = activeRepoPathRef.current;
    setStagingBusy((current) => new Set([...current, ...paths]));
    try {
      await invoke('workspace_git_stage_paths', { projectId: id, paths, repoPath });
      const generation = refreshGenerationRef.current;
      await Promise.all([fetchStatus(generation), fetchStagedPaths(generation)]);
    } catch (err) {
      showToast(String(err) || 'Failed to stage.', 'error');
    } finally {
      setStagingBusy((current) => {
        const next = new Set(current);
        for (const path of paths) next.delete(path);
        return next;
      });
    }
  }

  async function unstagePaths(paths: string[]) {
    const id = projectIdRef.current;
    if (!id || paths.length === 0) return;
    const repoPath = activeRepoPathRef.current;
    setStagingBusy((current) => new Set([...current, ...paths]));
    try {
      await invoke('workspace_git_unstage_paths', { projectId: id, paths, repoPath });
      const generation = refreshGenerationRef.current;
      await Promise.all([fetchStatus(generation), fetchStagedPaths(generation)]);
    } catch (err) {
      showToast(String(err) || 'Failed to unstage.', 'error');
    } finally {
      setStagingBusy((current) => {
        const next = new Set(current);
        for (const path of paths) next.delete(path);
        return next;
      });
    }
  }

  function toggleExpanded(file: string) {
    setExpandedFiles((current) => {
      const next = new Set(current);
      if (next.has(file)) next.delete(file);
      else next.add(file);
      return next;
    });
  }

  function toggleExpandAll() {
    if (allListedFiles.length === 0) return;
    setExpandedFiles(allExpanded ? new Set() : new Set(allListedFiles));
  }

  async function fetchStatus(generation: number, silent = false) {
    const id = projectIdRef.current;
    if (!id) return;
    const repoPath = activeRepoPathRef.current;
    const cacheKey = gitStatusCacheKey(id, repoPath);

    const requestGeneration = ++statusRequestGenerationRef.current;
    if (!silent) setIsFetchingStatus(true);
    try {
      const status = await invoke<GitStatus>(
        'workspace_git_status',
        repoPath ? { projectId: id, repoPath } : { projectId: id },
      );
      if (generation !== refreshGenerationRef.current || requestGeneration !== statusRequestGenerationRef.current) return;
      useGitStatusCache.getState().setStatus(cacheKey, status);
      setDiffRefreshKey((k) => k + 1);

      const files = [...status.modified, ...status.added, ...status.deleted, ...status.untracked];
      const nextSelection = new Set<string>();
      for (const file of files) {
        if (!knownFilesRef.current.has(file) || selectedFilesRef.current.has(file)) nextSelection.add(file);
      }
      setSelectedFiles(nextSelection);
      selectedFilesRef.current = nextSelection;
      const nextKnown = new Set(files);
      setKnownFiles(nextKnown);
      knownFilesRef.current = nextKnown;

      // Never type over the user. An empty box is only fair game once the grace
      // window they opened by touching it has lapsed (COMMIT_MESSAGE_GRACE_MS).
      const commitBoxIsTheirs = Date.now() < commitGraceUntilRef.current;
      if (!commitBoxIsTheirs && !commitMessageRef.current.trim()) {
        const filenames = files.map((filePath) => {
          const parts = filePath.split(/[/\\]/);
          return parts[parts.length - 1];
        });
        const uniqueFilenames = Array.from(new Set(filenames));
        let nextMessage = '';
        if (uniqueFilenames.length === 1) nextMessage = `Update ${uniqueFilenames[0]}`;
        else if (uniqueFilenames.length === 2) nextMessage = `Update ${uniqueFilenames[0]} and ${uniqueFilenames[1]}`;
        else if (uniqueFilenames.length > 2) nextMessage = `Update ${uniqueFilenames[0]}, ${uniqueFilenames[1]} and ${uniqueFilenames.length - 2} other files`;
        else nextMessage = 'Auto-update from Forge';

        if (files.length > 0) {
          setCommitMessage(nextMessage);
          commitMessageRef.current = nextMessage;
        }
      }
    } catch (err) {
      if (generation !== refreshGenerationRef.current || requestGeneration !== statusRequestGenerationRef.current) return;
      const msg = String(err);
      if (repoPath && msg.toLowerCase().includes('does not exist')) {
        clearViewedWorktree(id);
        return;
      }
      console.error('Failed to get git status:', err);
      setErrorMsg(msg);
    } finally {
      if (generation === refreshGenerationRef.current && requestGeneration === statusRequestGenerationRef.current) {
        setIsFetchingStatus(false);
      }
    }
  }

  async function fetchHistory(generation: number, silent = false) {
    const id = projectIdRef.current;
    if (!id) return;
    const repoPath = activeRepoPathRef.current;
    const cacheKey = gitStatusCacheKey(id, repoPath);

    const requestGeneration = ++historyRequestGenerationRef.current;
    if (!silent) setIsFetchingHistory(true);
    try {
      const history = await invoke<GitLogEntry[]>(
        'workspace_git_log',
        repoPath ? { projectId: id, repoPath } : { projectId: id },
      );
      if (generation !== refreshGenerationRef.current || requestGeneration !== historyRequestGenerationRef.current) return;
      useGitStatusCache.getState().setHistory(cacheKey, history);
    } catch (err) {
      if (generation !== refreshGenerationRef.current || requestGeneration !== historyRequestGenerationRef.current) return;
      console.error('Failed to get git history:', err);
    } finally {
      if (generation === refreshGenerationRef.current && requestGeneration === historyRequestGenerationRef.current) {
        setIsFetchingHistory(false);
      }
    }
  }

  /**
   * Commit whatever is staged, after reconciling the index with the checkbox
   * selection by explicit path — never a blanket `git add -A`. In this app several
   * agents can be editing the same working tree at once, so a bare `-A` would sweep
   * another agent's in-flight edits (or work the user hasn't gotten to) into this
   * commit. See `.spacron/memory/dev-tools-roadmap-priorities.md`.
   *
   * A file already staged via the per-hunk diff view (partial or whole) is left
   * alone when it's checked — only files with nothing staged yet get an explicit
   * `git add`, so hunk-level choices already made are never clobbered by the
   * bulk checkbox. Unchecking a staged file unstages it entirely, which is the
   * one place the checkbox acts more bluntly than the hunk view.
   */
  async function triggerGitCommit(andPush = false) {
    const id = projectIdRef.current;
    if (!id || !commitMessage.trim() || commitInFlightRef.current) return;
    if (allChangedFiles.length > 0 && selectedCount === 0 && stagedPathsRef.current.size === 0) {
      showToast('Select at least one file to commit.', 'warning');
      return;
    }

    const wantStaged = allSelected ? new Set(allChangedFiles) : selectedFiles;
    const alreadyStaged = stagedPathsRef.current;
    const toStage = allChangedFiles.filter((f) => wantStaged.has(f) && !alreadyStaged.has(f));
    const toUnstage = allChangedFiles.filter((f) => !wantStaged.has(f) && alreadyStaged.has(f));

    commitInFlightRef.current = true;
    setIsCommitting(true);
    if (andPush) setIsCommittingAndPushing(true);
    const repoPath = activeRepoPathRef.current;
    showToast(amendMode ? 'Amending last commit...' : 'Committing changes...', 'info');
    let committed = false;
    try {
      if (toStage.length > 0) {
        await invoke('workspace_git_stage_paths', { projectId: id, paths: toStage, repoPath });
      }
      if (toUnstage.length > 0) {
        await invoke('workspace_git_unstage_paths', { projectId: id, paths: toUnstage, repoPath });
      }
      await invoke<string>('workspace_git_commit_staged', {
        projectId: id,
        message: commitMessage.trim(),
        amend: amendMode,
        repoPath,
      });
      committed = true;
      showToast(amendMode ? 'Amended the last commit!' : 'Successfully committed changes!', 'success');
      setCommitMessage('');
      commitMessageRef.current = '';
      // The box is empty because the message just shipped — a fresh suggestion
      // for the next commit is wanted, and there is nothing to restore.
      clearCommitGrace();
      setAmendMode(false);
      setCommitOpen(false);
      // The next commit needs fresh file and index state. History and branch
      // information can finish loading after the commit button is ready.
      await refreshAll(false, false);
      // Cleanup can change the index, so refresh again if it acted.
      void cleanupStaleWorktrees(id).then((removed) => {
        if (removed > 0) void refreshAll();
      });
    } catch (err) {
      console.error(err);
      showToast(String(err) || 'Git commit failed.', 'error');
    } finally {
      commitInFlightRef.current = false;
      setIsCommitting(false);
      setIsCommittingAndPushing(false);
    }

    if (committed && andPush) {
      await triggerGitPush();
    }
  }

  async function triggerGitPush() {
    const id = projectIdRef.current;
    if (!id) return;
    const repoPath = activeRepoPathRef.current;

    setIsPushing(true);
    showToast('Pushing to GitHub...', 'info');
    try {
      const response = await invoke<string>(
        'workspace_git_push',
        repoPath ? { projectId: id, repoPath } : { projectId: id },
      );
      showToast(response || 'Successfully pushed to GitHub!', 'success');
      await refreshAll();
    } catch (err) {
      console.error(err);
      showToast(String(err) || 'Git push failed.', 'error');
    } finally {
      setIsPushing(false);
    }
  }

  async function triggerGitPull() {
    const id = projectIdRef.current;
    if (!id || isPulling) return;
    const repoPath = activeRepoPathRef.current;

    setIsPulling(true);
    showToast('Pulling remote changes...', 'info');
    try {
      await invoke<void>(
        'workspace_git_pull',
        repoPath ? { projectId: id, repoPath } : { projectId: id },
      );
      showToast('Pull complete.', 'success');
    } catch (err) {
      console.error(err);
      showToast(String(err) || 'Git pull failed.', 'error');
    } finally {
      setIsPulling(false);
      if (projectIdRef.current === id) void refreshAll();
    }
  }

  async function handleFileClick(relativePath: string) {
    const currentProject = projectRef.current;
    if (!currentProject) return;
    const root = activeRepoPathRef.current ?? currentProject.root_path;
    try {
      await openFile(`${root}/${relativePath}`);
    } catch (err) {
      console.error('Failed to open file:', err);
      showToast('Failed to open file', 'error');
    }
  }

  async function confirmDiscardFile(relativePath: string) {
    const id = projectIdRef.current;
    if (!id) return;
    const { name } = splitFilePath(relativePath);
    setPendingDiscardFile(null);
    const repoPath = activeRepoPathRef.current;
    try {
      await invoke(
        'workspace_git_discard_file',
        repoPath ? { projectId: id, filePath: relativePath, repoPath } : { projectId: id, filePath: relativePath },
      );
      showToast(`Discarded changes for ${name}`, 'success');
      setExpandedFiles((current) => {
        if (!current.has(relativePath)) return current;
        const next = new Set(current);
        next.delete(relativePath);
        return next;
      });
      await refreshAll();
    } catch (err) {
      showToast(`Failed to discard changes: ${err}`, 'error');
    }
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      setCommitOpen(false);
      return;
    }
    if (event.key === 'Enter' && (!event.shiftKey || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void triggerGitCommit(false);
    }
  }

  async function generateCommitMessage() {
    const id = projectIdRef.current;
    if (!id) return;
    const repoPath = activeRepoPathRef.current;

    setIsGeneratingMsg(true);
    try {
      const diff = await invoke<string>(
        'workspace_git_diff',
        repoPath ? { projectId: id, filePath: null, repoPath } : { projectId: id, filePath: null },
      );
      const untrackedSection = gitStatus?.untracked.length ? `\n\nNew untracked files:\n${gitStatus.untracked.join('\n')}` : '';
      const context = (diff || '') + untrackedSection;
      if (!context.trim()) {
        showToast('No changes to summarize.', 'info');
        return;
      }

      const currentBranch = viewedWorktreeRef.current?.branch ?? branchesRef.current?.current ?? '(detached)';
      const changedSummary = allChangedFiles.length > 0 ? allChangedFiles.join('\n') : 'Modified project files';
      const prompt = [
        'You are generating a single concise git commit message for this repository.',
        'Return ONLY the commit message text. Do not include markdown formatting preamble, explanation, quotes, or code fences.',
        '',
        'Rules:',
        '- First line: imperative mood, <= 72 characters, no trailing period.',
        '- Optional body: blank line after first line, then concise bullet points explaining WHY.',
        '- Focus on the primary developer-visible change.',
        '',
        `Branch: ${currentBranch}`,
        '',
        'Changed files:',
        changedSummary,
        '',
        'Diff patch:',
        '```diff',
        context.slice(0, 16_000),
        '```'
      ].join('\n');

      const projConfig = project ? projectConfigFor(get(allProjectSettings), project.root_path, id) : null;
      const defaultCfg = getProjectConfig('__default__');
      const scSettings =
        projConfig?.sourceControl?.defaultCommitAgent
          ? projConfig.sourceControl
          : defaultCfg?.sourceControl || DEFAULT_SOURCE_CONTROL_SETTINGS;

      const targetAgentCmd = scSettings.defaultCommitAgent || 'codex';
      const targetModel = scSettings.defaultCommitModel || null;
      const targetAgentObj = roster.find((a) => a.command === targetAgentCmd) ?? { command: targetAgentCmd, name: targetAgentCmd };

      try {
        const message = await invoke<string>('agent_cli_generate_commit_message', {
          projectId: id,
          worktreePath: repoPath || projectRef.current?.root_path || null,
          agent: targetAgentCmd,
          model: targetModel,
          prompt,
        });

        if (message && message.trim()) {
          setCommitMessage(message.trim());
          commitMessageRef.current = message.trim();
          showToast(
            `Generated commit message with ${targetAgentObj.name}${targetModel ? ` (${targetModel})` : ''}`,
            'success'
          );
          return;
        }
      } catch (cliErr) {
        console.warn('CLI commit message generation failed, checking for provider fallback', cliErr);
        const currentProvider = providerRef.current;
        const local = isLocalProvider(currentProvider);
        const baseUrl = local ? getProviderBaseUrl(currentProvider) : '';
        if (local || isProviderApiKeyConfiguredLocal(currentProvider)) {
          try {
            const fallbackMsg = await invoke<string>('ai_generate_commit_message', {
              diff: context,
              provider: currentProvider,
              model: modelRef.current,
              apiKey: '',
              baseUrl: baseUrl || undefined,
            });
            if (fallbackMsg && fallbackMsg.trim()) {
              setCommitMessage(fallbackMsg.trim());
              commitMessageRef.current = fallbackMsg.trim();
              showToast(
                `Generated commit message with ${getProviderDef(currentProvider).label}`,
                'success'
              );
              return;
            }
          } catch {
            // If fallback also fails, throw original CLI error
          }
        }
        throw cliErr;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(
        `Failed to generate commit message: ${msg}. Configure your agent in Settings → Connections.`,
        'error'
      );
    } finally {
      setIsGeneratingMsg(false);
    }
  }

  async function createBranchSubmit() {
    const currentProject = projectRef.current;
    if (!newBranchName.trim() || !currentProject) return;
    try {
      await createBranch(currentProject.id, newBranchName.trim(), newBranchFrom || undefined);
      setNewBranchMode(false);
      setBranchError(null);
    } catch (err) {
      setBranchError(String(err));
    }
  }

  function formatBranchActionError(err: unknown, branch: string): string {
    const raw = String(err);
    const lower = raw.toLowerCase();
    if (lower.includes('already used by worktree')) {
      return `Branch '${branch}' is already checked out in another worktree. Git only allows a branch in one worktree at a time — use that worktree or remove it first.`;
    }
    if (lower.includes('used by worktree')) {
      return `Branch '${branch}' is checked out in another worktree. Remove that worktree first before deleting the branch.`;
    }
    if (lower.includes('not fully merged')) {
      return `Branch '${branch}' has unmerged commits. Use Force delete to remove it anyway.`;
    }
    const dirtyMatch = raw.match(/DIRTY:\s*(.+)/);
    if (dirtyMatch) {
      return dirtyMatch[1].trim();
    }
    return raw;
  }

  function isForceDeletableError(err: unknown): boolean {
    const lower = String(err).toLowerCase();
    return (
      lower.includes('dirty:') ||
      lower.includes('uncommitted changes') ||
      lower.includes('not fully merged') ||
      lower.includes('unmerged commits') ||
      lower.includes('has not been merged')
    );
  }

  /** Switch Files and Changes directly into an already-known worktree folder. */
  function selectManagedWorktree(wt: { path: string; branch: string | null; label: string }) {
    const currentProject = projectRef.current;
    if (!currentProject) return;
    setViewedWorktree(currentProject.id, { path: wt.path, branch: wt.branch || wt.label });
    setBranchPickerOpen(false);
    setBranchError(null);
  }

  async function confirmDeleteDetachedWorktree(wt: { path: string; label: string }, force = false) {
    const currentProject = projectRef.current;
    if (!currentProject) return;
    setDeleteConfirmBranch(null);
    setForceDeleteBranch(null);
    try {
      const projectWt = (allWorktrees[currentProject.id] ?? []).find(
        (row) => !row.is_main && normalizePathKey(row.path) === normalizePathKey(wt.path),
      );
      if (projectWt) {
        const res = await deleteProjectWorktree(currentProject.id, projectWt.path, force);
        if (!res.ok) {
          setBranchError(res.error);
          return;
        }
      } else {
        await invoke('workspace_git_remove_worktree', {
          projectId: currentProject.id,
          worktreePath: wt.path,
          deleteBranch: false,
          branch: null,
          requireMerged: !force,
        });
      }
      if (viewedWorktreeRef.current && normalizePathKey(viewedWorktreeRef.current.path) === normalizePathKey(wt.path)) {
        clearViewedWorktree(currentProject.id);
      }
      await Promise.all([
        refreshBranches(currentProject.id),
        refreshWorktreeLists(currentProject.id, currentProject.root_path),
      ]);
      setBranchError(null);
    } catch (err) {
      setBranchError(formatBranchActionError(err, wt.label));
    }
  }

  /** Switch Files and Source Control directly into the worktree holding `branch`. */
  async function openWorktreeBranch(branch: string) {
    const currentProject = projectRef.current;
    if (!currentProject) return;
    setBranchError(null);
    const path = await findBranchWorktree(currentProject.id, currentProject.root_path, branch);
    if (projectRef.current?.id !== currentProject.id) return;
    if (path) {
      setViewedWorktree(currentProject.id, { path, branch });
      setBranchPickerOpen(false);
      return;
    }
    setBranchError(
      `Branch '${branch}' is already checked out in another worktree. Git only allows a branch in one worktree at a time — use that worktree or remove it first.`,
    );
  }

  async function switchBranch(branch: string) {
    const currentProject = projectRef.current;
    if (!currentProject) return;
    const currentViewed = viewedWorktreeRef.current;
    if (currentViewed && branch === currentViewed.branch) {
      setBranchPickerOpen(false);
      setBranchError(null);
      return;
    }
    if (currentViewed && mainCheckoutBranch && branch === mainCheckoutBranch) {
      clearViewedWorktree(currentProject.id);
      setBranchPickerOpen(false);
      setBranchError(null);
      return;
    }
    if (worktreeBranchSet.has(branch)) {
      await openWorktreeBranch(branch);
      return;
    }
    if (!currentViewed && branch === branchesRef.current?.current) {
      setBranchPickerOpen(false);
      setBranchError(null);
      return;
    }
    try {
      if (currentViewed) {
        clearViewedWorktree(currentProject.id);
      }
      await checkoutBranch(currentProject.id, branch);
      setBranchPickerOpen(false);
      setBranchError(null);
    } catch (err) {
      setBranchError(formatBranchActionError(err, branch));
    }
  }

  async function createFromRemote(branch: string) {
    const currentProject = projectRef.current;
    if (!currentProject) return;
    const slashIdx = branch.indexOf('/');
    const localName = slashIdx > 0 ? branch.slice(slashIdx + 1).trim() : '';
    if (!localName || localName === 'HEAD') return;
    const currentBranches = branchesRef.current;
    const currentViewed = viewedWorktreeRef.current;
    const hasLocal = currentBranches?.local.includes(localName) ?? false;
    if (hasLocal && currentViewed && localName === currentViewed.branch) {
      setBranchPickerOpen(false);
      setBranchError(null);
      return;
    }
    if (hasLocal && currentViewed && mainCheckoutBranch && localName === mainCheckoutBranch) {
      clearViewedWorktree(currentProject.id);
      setBranchPickerOpen(false);
      setBranchError(null);
      return;
    }
    if (hasLocal && worktreeBranchSet.has(localName)) {
      await openWorktreeBranch(localName);
      return;
    }
    try {
      if (currentViewed) {
        clearViewedWorktree(currentProject.id);
      }
      if (hasLocal) {
        if (currentBranches?.current !== localName) {
          await checkoutBranch(currentProject.id, localName);
        }
      } else {
        await createBranch(currentProject.id, localName, branch);
      }
      setBranchPickerOpen(false);
      setBranchError(null);
    } catch (err) {
      setBranchError(formatBranchActionError(err, localName));
    }
  }

  async function confirmDeleteBranch(branch: string, force = false) {
    const currentProject = projectRef.current;
    if (!currentProject) return;
    setDeleteConfirmBranch(null);
    setForceDeleteBranch(null);

    const projectWt = (allWorktrees[currentProject.id] ?? []).find(
      (wt) => !wt.is_main && wt.branch === branch,
    );

    try {
      if (projectWt) {
        const res = await deleteProjectWorktree(currentProject.id, projectWt.path, force);
        if (!res.ok) {
          if (res.dirty && !force) {
            setForceDeleteBranch(branch);
          }
          setBranchError(res.error);
          return;
        }
        if (viewedWorktreeRef.current?.branch === branch) {
          clearViewedWorktree(currentProject.id);
        }
        if (res.preservedBranch) {
          if (force) {
            await deleteBranch(currentProject.id, branch, true);
          } else {
            await Promise.all([
              refreshBranches(currentProject.id),
              refreshProjectWorktrees(currentProject.id, currentProject.root_path),
            ]);
            setForceDeleteBranch(branch);
            setBranchError(`Removed worktree, but branch '${branch}' has unmerged commits. Use Force delete to remove it anyway.`);
            return;
          }
        }
        await Promise.all([
          refreshBranches(currentProject.id),
          refreshWorktreeLists(currentProject.id, currentProject.root_path),
        ]);
        setBranchError(null);
        return;
      }

      try {
        await deleteBranch(currentProject.id, branch, force);
      } catch (err) {
        // Fallback when talking to an older daemon whose `workspace_git_branch_delete`
        // cannot tear down a managed agent/thread worktree itself.
        if (!String(err).toLowerCase().includes('used by worktree')) {
          throw err;
        }
        const safeName = branch.replace(/\//g, '-');
        const managedPaths = await invoke<string[]>('workspace_git_list_worktrees', {
          projectId: currentProject.id,
        }).catch(() => [] as string[]);
        const match = managedPaths.find((p) => {
          const base = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
          return base === safeName;
        });
        if (!match) {
          throw err;
        }
        await invoke('workspace_git_remove_worktree', {
          projectId: currentProject.id,
          worktreePath: match,
          deleteBranch: true,
          branch,
          requireMerged: !force,
        });
        await refreshBranches(currentProject.id);
      }

      if (viewedWorktreeRef.current?.branch === branch) {
        clearViewedWorktree(currentProject.id);
      }
      void refreshWorktreeLists(currentProject.id, currentProject.root_path);
      setBranchError(null);
    } catch (err) {
      await Promise.all([
        refreshBranches(currentProject.id),
        refreshWorktreeLists(currentProject.id, currentProject.root_path),
      ]);
      if (!force && isForceDeletableError(err)) {
        setForceDeleteBranch(branch);
      }
      setBranchError(formatBranchActionError(err, branch));
    }
  }

  async function copyPublishCode() {
    if (!github.device) return;
    try {
      await navigator.clipboard.writeText(github.device.user_code);
      setPublishCopied(true);
      window.setTimeout(() => setPublishCopied(false), 2000);
    } catch {
      // Clipboard unavailable — the code stays visible on screen.
    }
  }

  function renderPublishForm() {
    return (
      <div className="publish-form">
        <div className="publish-title">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2C6.48 2 2 6.48 2 12c0 4.42 2.87 8.17 6.84 9.5.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.89 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.69-4.57 4.94.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 22 12c0-5.52-4.48-10-10-10z" />
          </svg>
          <div>
            <strong>Publish to GitHub</strong>
            <div className="publish-subtitle">
              {notAGitRepo ? 'Initialize Git and push this folder to a new repository.' : 'Push this project to a new repository.'}
            </div>
          </div>
        </div>
        <div className="publish-signin">
          {github.identity ? (
            <div className="publish-signedin">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <span>
                Signed in as <strong>{github.identity.login}</strong>
              </span>
            </div>
          ) : github.signingIn ? (
            github.device ? (
              <div className="publish-device">
                <div className="publish-device-row">
                  <code className="publish-device-code">{github.device.user_code}</code>
                  <button className="publish-help" onClick={() => void copyPublishCode()}>
                    {publishCopied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="publish-device-waiting">
                  <span className="publish-spinner" aria-hidden="true" />
                  <span>Waiting for approval in your browser…</span>
                  <button className="publish-help" onClick={() => github.openInBrowser(github.device!.verification_uri)}>
                    Open github.com/login/device
                  </button>
                </div>
                <button className="publish-help" onClick={github.cancel}>
                  Cancel sign-in
                </button>
              </div>
            ) : (
              <div className="publish-device-waiting">
                <span className="publish-spinner" aria-hidden="true" />
                <span>Signing in with your GitHub CLI…</span>
                <button className="publish-help" onClick={github.cancel}>
                  Cancel
                </button>
              </div>
            )
          ) : (
            <div className="publish-signin-actions">
              {github.options?.oauth_available && (
                <button className="publish-signin-btn primary" onClick={() => void github.start()}>
                  Sign in with GitHub
                </button>
              )}
              {github.options?.gh_cli_available && (
                <button className="publish-signin-btn" onClick={() => void github.importGhCli()}>
                  Use my GitHub CLI sign-in
                </button>
              )}
              {github.options && !github.options.oauth_available && !github.options.gh_cli_available && (
                <div className="publish-note">GitHub sign-in isn&rsquo;t available in this build.</div>
              )}
            </div>
          )}
        </div>
        <label className="publish-field">
          Repository name
          <input className="publish-input" type="text" placeholder="repository-name" value={publishName} onChange={(event) => setPublishName(event.target.value)} autoComplete="off" />
        </label>
        <label className="publish-field">
          <span>Description <span className="publish-optional">(optional)</span></span>
          <input className="publish-input" type="text" placeholder="What does this project do?" value={publishDesc} onChange={(event) => setPublishDesc(event.target.value)} autoComplete="off" />
        </label>
        <label className="publish-visibility">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            {publishPrivate ? (
              <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" /></>
            ) : (
              <><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></>
            )}
          </svg>
          <span>
            {publishPrivate ? 'Private repository' : 'Public repository'}
            <small>{publishPrivate ? 'Only people with access can view this code.' : 'Anyone on the internet can view this code.'}</small>
          </span>
          <input type="checkbox" role="switch" aria-label="Private repository" checked={publishPrivate} onChange={(event) => setPublishPrivate(event.target.checked)} />
        </label>
        {(github.error || publishError) && <div className="publish-err-msg">{github.error ?? publishError}</div>}
        <div className="publish-actions">
          <button className="publish-create-btn" onClick={() => void doPublish()} disabled={isPublishing || !publishName.trim() || !github.identity}>
            {isPublishing ? <><Spinner /><span>Publishing...</span></> : <span>Create &amp; Push</span>}
          </button>
          <button className="publish-cancel-btn" onClick={() => { setPublishOpen(false); setPublishError(null); github.cancel(); }}>Cancel</button>
        </div>
        <details className="publish-security-note">
          <summary>How is my sign-in stored?</summary>
          Spacron stores your GitHub sign-in in the OS keychain and uses it only to create repositories and push from this project.
        </details>
      </div>
    );
  }

  function renderFileRow(file: string, kind: FileKind, badge: string, openable: boolean) {
    const checked = selectedFiles.has(file);
    const isStaged = stagedPaths.has(file);
    const isBusy = stagingBusy.has(file);
    const isExpanded = expandedFiles.has(file);
    const id = projectIdRef.current;
    const { name, dir } = splitFilePath(file);
    const fileStat = gitStatus?.file_stats?.[file];
    const adds = fileStat?.[0] ?? 0;
    const dels = fileStat?.[1] ?? 0;

    return (
      <div key={`${kind}:${file}`} className={`sc-file-row${isExpanded ? ' is-expanded' : ''}`}>
        <div className={`sc-file-item ${kind}${checked ? '' : ' unselected'}${isStaged ? ' staged' : ''}`}>
          <input
            type="checkbox"
            className="sc-file-check"
            checked={checked}
            onChange={() => toggleFile(file)}
            title={checked ? 'Exclude from commit' : 'Include in commit'}
            aria-label={`Include ${file} in commit`}
          />
          <button
            type="button"
            className="sc-file-open"
            onClick={() => toggleExpanded(file)}
            title={`${isExpanded ? 'Hide' : 'Show'} diff for ${file}`}
          >
            <svg
              className={`sc-file-caret${isExpanded ? ' expanded' : ''}`}
              width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
            >
              <polyline points="9 18 15 12 9 6" />
            </svg>
            <FileIcon name={name} isDir={false} />
            <span className="sc-file-label">
              <span className="sc-file-name">{name}</span>
              {dir && <span className="sc-file-dir">{dir}</span>}
            </span>
          </button>
          {(adds > 0 || dels > 0) && (
            <span className="sc-file-diffstat" aria-label={`${adds} additions, ${dels} deletions`}>
              {adds > 0 && <span className="sc-stat-add">+{adds}</span>}
              {dels > 0 && <span className="sc-stat-del">-{dels}</span>}
            </span>
          )}
          <span className={`status-badge ${kind}`} title={kind}>{badge}</span>
          <span className="sc-file-actions">
            {openable && (
              <button
                type="button"
                className="sc-file-diff"
                onClick={() => void handleFileClick(file)}
                title={`Open ${file} in editor`}
                aria-label={`Open ${file}`}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  <polyline points="15 3 21 3 21 9" /><line x1="10" y1="14" x2="21" y2="3" />
                </svg>
              </button>
            )}
            <button
              type="button"
              className="sc-file-diff sc-file-discard"
              onClick={() => setPendingDiscardFile(file)}
              title={`Discard changes to ${file}`}
              aria-label={`Discard ${file}`}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <polyline points="3 3 3 8 8 8" />
              </svg>
            </button>
            <button
              type="button"
              className="sc-file-stage-toggle"
              disabled={isBusy || kind === 'conflicted'}
              onClick={() => void (isStaged ? unstagePaths([file]) : stagePaths([file]))}
              title={isStaged ? 'Unstage this file' : 'Stage this file'}
            >
              {isBusy ? <Spinner size={11} /> : isStaged ? '−' : '+'}
            </button>
          </span>
        </div>
        {isExpanded && id && (
          <div className="sc-file-expanded-diff">
            {diffMode === 'hunks' ? (
              <>
                {isStaged && (
                  <div className="sc-file-diff-side">
                    <div className="sc-file-diff-side-label">Staged for commit</div>
                    <HunkDiffView
                      projectId={id}
                      repoPath={activeRepoPath}
                      filePath={file}
                      side="staged"
                      onIndexChanged={() => {
                        const generation = refreshGenerationRef.current;
                        void Promise.all([fetchStatus(generation), fetchStagedPaths(generation)]);
                      }}
                    />
                  </div>
                )}
                <div className="sc-file-diff-side">
                  {isStaged && <div className="sc-file-diff-side-label">Unstaged</div>}
                  <HunkDiffView
                    projectId={id}
                    repoPath={activeRepoPath}
                    filePath={file}
                    side="unstaged"
                    onIndexChanged={() => {
                      const generation = refreshGenerationRef.current;
                      void Promise.all([fetchStatus(generation), fetchStagedPaths(generation)]);
                    }}
                  />
                </div>
              </>
            ) : (
              <InlineCodeDiff
                projectId={id}
                repoPath={activeRepoPath}
                filePath={file}
                mode={diffMode}
                wrapLines={wrapLines}
                refreshKey={diffRefreshKey}
              />
            )}
          </div>
        )}
      </div>
    );
  }

  function renderGraphChar(char: string, idx: number) {
    const style = { color: getGraphColor(idx) };
    if (char === '*') return <span key={idx} className="graph-node" style={style}>&bull;</span>;
    if (char === '|') return <span key={idx} className="graph-line" style={style}>&#9474;</span>;
    if (char === '/') return <span key={idx} className="graph-line" style={style}>/</span>;
    if (char === '\\') return <span key={idx} className="graph-line" style={style}>\</span>;
    if (char === '_') return <span key={idx} className="graph-line" style={style}>&#9472;</span>;
    return <span key={idx} className="graph-space">{char}</span>;
  }

  const mainCheckoutBranch =
    branches?.main_branch ??
    (projectId ? (allWorktrees[projectId] ?? []).find((wt) => wt.is_main)?.branch ?? null : null) ??
    lastMainBranchRef.current;

  const activeBranchLabel = viewedWorktree?.branch ?? branches?.current ?? 'no branch';

  const managedWorktrees = useMemo(() => {
    const seen = new Set<string>();
    const list: { path: string; branch: string | null; label: string }[] = [];
    const add = (path: string, branch: string | null, fallbackName: string) => {
      const key = normalizePathKey(path);
      if (!key || seen.has(key)) return;
      if (project && key === normalizePathKey(project.root_path)) return;
      seen.add(key);
      list.push({ path, branch: branch || null, label: branch || fallbackName });
    };
    if (projectId) {
      for (const wt of allWorktrees[projectId] ?? []) {
        if (!wt.is_main && !wt.missing) {
          add(wt.path, wt.branch, wt.name);
        }
      }
    }
    for (const wt of chatTrees) {
      add(wt.path, wt.branch, wt.name);
    }
    return list;
  }, [allWorktrees, chatTrees, projectId, project]);

  const worktreeBranchSet = useMemo(() => {
    const set = new Set<string>(branches?.worktree_branches ?? []);
    if (viewedWorktree?.branch) {
      set.add(viewedWorktree.branch);
    }
    for (const wt of managedWorktrees) {
      if (wt.branch) set.add(wt.branch);
    }
    if (mainCheckoutBranch) {
      set.delete(mainCheckoutBranch);
    }
    return set;
  }, [branches?.worktree_branches, viewedWorktree?.branch, managedWorktrees, mainCheckoutBranch]);

  const managedWorktreeBranches = useMemo(
    () => new Set(managedWorktrees.map((wt) => wt.branch).filter((b): b is string => Boolean(b))),
    [managedWorktrees],
  );

  const searchLower = branchSearch.trim().toLowerCase();
  const filteredWorktrees = managedWorktrees.filter(
    (wt) => !searchLower || wt.label.toLowerCase().includes(searchLower) || wt.path.toLowerCase().includes(searchLower),
  );
  const filteredLocalBranches = (branches?.local ?? []).filter(
    (branch) =>
      !managedWorktreeBranches.has(branch) &&
      (!searchLower || branch.toLowerCase().includes(searchLower)),
  );
  const filteredRemoteBranches = (branches?.remote ?? []).filter(
    (branch) =>
      branch.includes('/') &&
      !branch.endsWith('/HEAD') &&
      (!searchLower || branch.toLowerCase().includes(searchLower)),
  );

  const canCommit = !isCommitting && !!commitMessage.trim() && (totalChanges === 0 || selectedCount > 0 || stagedPaths.size > 0);

  return (
    <>
      <div className="source-control">
        {project && (
          <div className="sc-toolbar">
            <div className="sc-toolbar-top">
              <button
                type="button"
                className={`branch-name-btn${branchPickerOpen ? ' open' : ''}`}
                onClick={() => {
                  setBranchPickerOpen((open) => !open);
                  setNewBranchMode(false);
                  setBranchSearch('');
                }}
                title="Switch branch or worktree"
              >
                <BranchIcon className="branch-icon" />
                <span className="branch-name-text">{activeBranchLabel}</span>
                {viewedWorktree && <span className="branch-worktree-badge">worktree</span>}
                <svg className={`sc-branch-chevron${branchPickerOpen ? ' open' : ''}`} width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              <div className="sc-header-actions">
                <button
                  type="button"
                  className="header-btn"
                  onClick={() => {
                    setNewBranchMode((open) => !open);
                    setNewBranchName('');
                    setNewBranchFrom(branchesRef.current?.current || '');
                    setBranchPickerOpen(false);
                  }}
                  title="New branch"
                  aria-label="New branch"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                    <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="header-btn"
                  onClick={() => void triggerGitPull()}
                  title={behindCount > 0 ? `Pull ${behindCount} incoming commit${behindCount === 1 ? '' : 's'}` : 'Pull remote changes'}
                  aria-label="Pull remote changes"
                  disabled={isPulling}
                >
                  {isPulling ? (
                    <Spinner size={13} />
                  ) : (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="12" y1="5" x2="12" y2="19" /><polyline points="19 12 12 19 5 12" />
                    </svg>
                  )}
                </button>
                <button
                  type="button"
                  className="header-btn"
                  onClick={() => void refreshAll()}
                  title="Refresh status and commits"
                  aria-label="Refresh status and commits"
                  disabled={isFetchingStatus || isFetchingHistory}
                >
                  <svg className={isFetchingStatus || isFetchingHistory ? 'spin' : undefined} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="23 4 23 10 17 10" />
                    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="header-btn"
                  title="Open Issues"
                  aria-label="Open Issues"
                  onClick={onOpenIssues}
                >
                  <IssueIcon size={13} />
                </button>
              </div>
            </div>

            {!notAGitRepo && (
              <div className="sc-actions-bar">
                <div className="sc-summary-group">
                  {totalChanges > 0 ? (
                    <span className="sc-diff-pill" title={`${totalChanges} changed file${totalChanges === 1 ? '' : 's'}`}>
                      {totalAdditions > 0 && <span className="sc-stat-add">+{totalAdditions}</span>}
                      {totalDeletions > 0 && <span className="sc-stat-del">-{totalDeletions}</span>}
                      {totalAdditions === 0 && totalDeletions === 0 && <span>{totalChanges} {totalChanges === 1 ? 'file' : 'files'}</span>}
                    </span>
                  ) : (
                    <span className="sc-clean-pill">Clean</span>
                  )}
                  {branches?.has_remote && (
                    isUnpublished ? (
                      <span className="sync-badge unpublished" title="Local branch not published to remote yet">Local</span>
                    ) : (aheadCount > 0 || behindCount > 0) && (
                      <span className="sync-badge" title={`${aheadCount} ahead / ${behindCount} behind ${branches?.upstream}`}>
                        {aheadCount > 0 && <span className="ahead">&uarr;{aheadCount}</span>}
                        {behindCount > 0 && <span className="behind">&darr;{behindCount}</span>}
                      </span>
                    )
                  )}
                </div>

                <div className="sc-quick-actions">
                  {activeTab === 'changes' && totalChanges > 0 && (
                    <div className="sc-diff-controls">
                      <button
                        type="button"
                        className={`sc-icon-btn sc-expand-all-btn${allExpanded ? ' active' : ''}`}
                        onClick={toggleExpandAll}
                        aria-pressed={allExpanded}
                        aria-label={allExpanded ? 'Collapse all diffs' : 'Expand all diffs'}
                        title={allExpanded ? 'Collapse all diffs' : 'Expand all diffs'}
                      >
                        {allExpanded ? (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m7 20 5-5 5 5" />
                            <path d="m7 4 5 5 5-5" />
                          </svg>
                        ) : (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m7 15 5 5 5-5" />
                            <path d="m7 9 5-5 5 5" />
                          </svg>
                        )}
                      </button>

                      <div className="sc-diff-mode-group" role="group" aria-label="Diff view mode">
                        <button
                          type="button"
                          className={`sc-mode-btn${diffMode === 'inline' ? ' active' : ''}`}
                          onClick={() => setDiffMode('inline')}
                          aria-pressed={diffMode === 'inline'}
                          aria-label="Inline diff"
                          title="Inline diff"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="3" width="18" height="18" rx="2.5" />
                            <line x1="3" y1="9" x2="21" y2="9" />
                            <line x1="3" y1="15" x2="21" y2="15" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className={`sc-mode-btn${diffMode === 'split' ? ' active' : ''}`}
                          onClick={() => setDiffMode('split')}
                          aria-pressed={diffMode === 'split'}
                          aria-label="Split diff"
                          title="Split diff"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="3" width="18" height="18" rx="2.5" />
                            <line x1="12" y1="3" x2="12" y2="21" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          className={`sc-mode-btn${diffMode === 'hunks' ? ' active' : ''}`}
                          onClick={() => setDiffMode('hunks')}
                          aria-pressed={diffMode === 'hunks'}
                          aria-label="Stage hunks"
                          title="Stage individual hunks or lines"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 4v8" />
                            <path d="M8 8h8" />
                            <path d="M8 18h8" />
                          </svg>
                        </button>
                      </div>

                      <button
                        type="button"
                        className={`sc-icon-btn sc-wrap-btn${wrapLines ? ' active' : ''}`}
                        onClick={() => setWrapLines((on) => !on)}
                        aria-pressed={wrapLines}
                        aria-label="Word wrap"
                        title={wrapLines ? 'Word wrap on (click to scroll horizontally)' : 'Word wrap off (click to wrap long lines)'}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="3" y1="6" x2="21" y2="6" />
                          <path d="M3 12h15a3 3 0 0 1 0 6h-4" />
                          <polyline points="16 15 13 18 16 21" />
                          <line x1="3" y1="18" x2="8" y2="18" />
                        </svg>
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    className={`sc-pill-btn${totalChanges > 0 ? ' primary' : ''}${commitOpen ? ' active' : ''}`}
                    onClick={() => {
                      setCommitOpen((open) => !open);
                      setBranchPickerOpen(false);
                      setNewBranchMode(false);
                    }}
                    aria-expanded={commitOpen}
                    title={totalChanges > 0 ? 'Commit changes' : 'Commit or amend last commit'}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="4" /><line x1="1.05" y1="12" x2="7" y2="12" /><line x1="17.01" y1="12" x2="22.96" y2="12" />
                    </svg>
                    <span>Commit</span>
                  </button>

                  {needsPublish ? (
                    <button
                      type="button"
                      className="sc-pill-btn"
                      onClick={() => void openPublish()}
                      title="Publish this repository to GitHub"
                    >
                      <span>Publish</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`sc-pill-btn${hasUnpushed && totalChanges === 0 ? ' primary' : hasUnpushed ? ' has-unpushed' : ''}`}
                      onClick={() => void triggerGitPush()}
                      disabled={isPushing}
                      title={hasUnpushed ? (isUnpublished ? 'Publish this branch to remote' : `Push ${aheadCount} commit${aheadCount === 1 ? '' : 's'} to remote`) : 'Push to remote'}
                    >
                      {isPushing ? (
                        <Spinner size={11} />
                      ) : (
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" />
                        </svg>
                      )}
                      <span>{isUnpublished ? 'Publish' : `Push${aheadCount > 0 ? ` ${aheadCount}` : ''}`}</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {commitOpen && !notAGitRepo && (
              <div className="sc-commit-popover">
                <div className="sc-commit-prompt">
                  <div className="sc-commit-prompt-head">
                    <span className="sc-commit-prompt-title">
                      {amendMode ? 'Amend last commit' : 'Commit message'}
                    </span>
                    <span className="sc-prompt-count">
                      {totalChanges > 0 ? `${selectedCount}/${totalChanges} files` : 'Clean'}
                    </span>
                    <button
                      type="button"
                      className="sc-commit-close"
                      onClick={() => setCommitOpen(false)}
                      aria-label="Close commit message"
                      title="Close"
                    >
                      &times;
                    </button>
                  </div>
                  <textarea
                    className="sc-commit-input"
                    autoFocus
                    placeholder={amendMode ? 'Amend commit message…' : 'Write a commit message…'}
                    value={commitMessage}
                    onFocus={() => armCommitGrace(commitMessageRef.current)}
                    onChange={(event) => {
                      armCommitGrace(commitMessageRef.current);
                      setCommitMessage(event.target.value);
                    }}
                    onKeyDown={handleInputKeyDown}
                    rows={2}
                  />
                  <div className="sc-commit-prompt-foot">
                    <label className="sc-amend-toggle" title="Amend the last commit instead of creating a new one">
                      <input
                        type="checkbox"
                        checked={amendMode}
                        disabled={isCommitting || isFetchingHistory}
                        onChange={(event) => {
                          const next = event.target.checked;
                          setAmendMode(next);
                          if (next && !commitMessage.trim()) {
                            const lastSubject = gitHistory?.find((entry) => entry.hash)?.subject;
                            if (lastSubject) {
                              setCommitMessage(lastSubject);
                              commitMessageRef.current = lastSubject;
                            }
                          }
                        }}
                      />
                      <span>Amend</span>
                    </label>

                    <div className="sc-commit-btns">
                      <button
                        type="button"
                        className="ai-gen-btn"
                        onClick={(e) => {
                          if (e.altKey) {
                            openSettings('source-control');
                            return;
                          }
                          void generateCommitMessage();
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openSettings('source-control');
                        }}
                        disabled={isGeneratingMsg}
                        title="Generate commit message with AI · Alt+Click or right-click to configure"
                        aria-label="Generate commit message with AI"
                      >
                        {isGeneratingMsg ? <Spinner size={12} /> : (
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 3l1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5z" />
                            <path d="M19 15l.75 2.25L22 18l-2.25.75L19 21l-.75-2.25L16 18l2.25-.75z" />
                          </svg>
                        )}
                      </button>
                      {branches?.has_remote && (
                        <button
                          type="button"
                          className="sc-pill-btn sc-prompt-btn"
                          onClick={() => void triggerGitCommit(true)}
                          disabled={!canCommit || isPushing}
                          title="Commit and push to remote"
                        >
                          {isCommittingAndPushing ? <Spinner size={11} /> : null}
                          <span>{amendMode ? 'Amend & push' : 'Commit & push'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="sc-pill-btn primary sc-prompt-btn commit-btn"
                        onClick={() => void triggerGitCommit(false)}
                        disabled={!canCommit}
                        title={
                          totalChanges > 0 && selectedCount === 0 && stagedPaths.size === 0
                            ? 'Select at least one file to commit'
                            : amendMode
                              ? `Amend last commit (Enter or ${formatShortcutLabel('Ctrl+Enter')})`
                              : `Commit changes (Enter or ${formatShortcutLabel('Ctrl+Enter')})`
                        }
                      >
                        {isCommitting && !isCommittingAndPushing ? (
                          <Spinner size={11} />
                        ) : (
                          <span>{amendMode ? 'Amend' : 'Commit'}</span>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {branchPickerOpen && (
              <div className="branch-picker">
                <input
                  className="branch-search"
                  type="text"
                  placeholder="Search branches or worktrees..."
                  value={branchSearch}
                  onChange={(event) => setBranchSearch(event.target.value)}
                />
                <div className="branch-list">
                  {filteredWorktrees.length > 0 && (
                    <>
                      <div className="branch-section-label">Worktrees</div>
                      {filteredWorktrees.map((wt) => {
                        const isCurrent = Boolean(
                          viewedWorktree && normalizePathKey(viewedWorktree.path) === normalizePathKey(wt.path),
                        );
                        const deleteKey = wt.branch ?? wt.path;
                        const canDelete = !isCurrent;
                        return (
                          <div key={wt.path} className={`branch-item in-worktree${isCurrent ? ' current' : ''}`}>
                            <button
                              type="button"
                              className="branch-item-name"
                              title={
                                isCurrent
                                  ? `Viewing worktree '${wt.label}' (${wt.path})`
                                  : `Switch Files & Changes to worktree '${wt.label}' (${wt.path})`
                              }
                              onClick={() => selectManagedWorktree(wt)}
                            >
                              <span className="branch-check-slot" aria-hidden="true">
                                {isCurrent && (
                                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                )}
                              </span>
                              <span className="branch-label">{wt.label}</span>
                              <span className="branch-worktree-badge">worktree</span>
                            </button>
                            {canDelete && (
                              deleteConfirmBranch === deleteKey ? (
                                <span className="delete-confirm-row">
                                  <button
                                    type="button"
                                    className="delete-yes"
                                    onClick={() => void (wt.branch ? confirmDeleteBranch(wt.branch) : confirmDeleteDetachedWorktree(wt))}
                                  >
                                    Delete
                                  </button>
                                  <button type="button" className="delete-no" onClick={() => setDeleteConfirmBranch(null)}>Cancel</button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="branch-delete-btn"
                                  onClick={() => setDeleteConfirmBranch(deleteKey)}
                                  title={wt.branch ? 'Delete worktree and branch' : 'Delete worktree'}
                                >
                                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                                    <polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" /><path d="M10 11v6M14 11v6" />
                                  </svg>
                                </button>
                              )
                            )}
                          </div>
                        );
                      })}
                      {filteredLocalBranches.length > 0 && (
                        <div className="branch-section-label">Branches</div>
                      )}
                    </>
                  )}
                  {filteredLocalBranches.map((branch) => {
                    const isCurrent = !viewedWorktree && branch === activeBranchLabel;
                    const inWorktree = worktreeBranchSet.has(branch);
                    const isMainCheckout = Boolean(viewedWorktree && mainCheckoutBranch && branch === mainCheckoutBranch);
                    const canDelete = !isCurrent && !isMainCheckout;
                    return (
                      <div key={branch} className={`branch-item${isCurrent ? ' current' : ''}${inWorktree ? ' in-worktree' : ''}`}>
                        <button
                          type="button"
                          className="branch-item-name"
                          title={
                            inWorktree
                              ? isCurrent
                                ? `Viewing worktree for '${branch}'`
                                : `Open worktree for '${branch}' in Files & Changes`
                              : isMainCheckout
                                ? `Return Files & Changes to main checkout ('${branch}')`
                                : undefined
                          }
                          onClick={() => void switchBranch(branch)}
                        >
                          <span className="branch-check-slot" aria-hidden="true">
                            {isCurrent && (
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                            )}
                          </span>
                          <span className="branch-label">{branch}</span>
                          {inWorktree && <span className="branch-worktree-badge">worktree</span>}
                          {isMainCheckout && <span className="branch-worktree-badge main">main</span>}
                        </button>
                        {canDelete && (
                          deleteConfirmBranch === branch ? (
                            <span className="delete-confirm-row">
                              <button type="button" className="delete-yes" onClick={() => void confirmDeleteBranch(branch)}>Delete</button>
                              <button type="button" className="delete-no" onClick={() => setDeleteConfirmBranch(null)}>Cancel</button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="branch-delete-btn"
                              onClick={() => setDeleteConfirmBranch(branch)}
                              title={inWorktree ? 'Delete worktree and branch' : 'Delete branch'}
                            >
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                                <polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" /><path d="M10 11v6M14 11v6" />
                              </svg>
                            </button>
                          )
                        )}
                      </div>
                    );
                  })}
                  {filteredRemoteBranches.length > 0 && (
                    <>
                      <div className="branch-section-label">Remote</div>
                      {filteredRemoteBranches.map((branch) => {
                        const localName = branch.slice(branch.indexOf('/') + 1);
                        const hasLocal = branches?.local.includes(localName) ?? false;
                        const remoteTitle =
                          hasLocal && branches?.current === localName
                            ? `Already on local branch '${localName}'`
                            : hasLocal
                              ? `Switch to local branch '${localName}'`
                              : `Checkout '${branch}' as local branch '${localName}'`;
                        return (
                          <div key={branch} className="branch-item remote">
                            <button
                              type="button"
                              className="branch-item-name"
                              title={remoteTitle}
                              onClick={() => void createFromRemote(branch)}
                            >
                              <span className="branch-check-slot" aria-hidden="true" />
                              <span className="branch-label">{branch}</span>
                            </button>
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
            )}

            {newBranchMode && (
              <div className="new-branch-form">
                <input
                  className="branch-input"
                  type="text"
                  placeholder="New branch name..."
                  value={newBranchName}
                  onChange={(event) => setNewBranchName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void createBranchSubmit();
                    if (event.key === 'Escape') setNewBranchMode(false);
                  }}
                />
                <div className="new-branch-actions">
                  <button type="button" className="branch-create-btn" onClick={() => void createBranchSubmit()}>Create branch</button>
                  <button type="button" className="branch-cancel-btn" onClick={() => setNewBranchMode(false)}>Cancel</button>
                </div>
              </div>
            )}

            {branchError && (
              <div className="branch-error">
                <span className="branch-error-text">{branchError}</span>
                <span className="branch-error-actions">
                  {forceDeleteBranch && (
                    <button
                      type="button"
                      className="branch-force-delete-btn"
                      onClick={() => void confirmDeleteBranch(forceDeleteBranch, true)}
                    >
                      Force delete
                    </button>
                  )}
                  <button type="button" onClick={() => { setBranchError(null); setForceDeleteBranch(null); }} aria-label="Dismiss error">&times;</button>
                </span>
              </div>
            )}

            {viewedWorktree && (
              <div className="sc-scope-note is-worktree">
                <div className="sc-scope-meta">
                  <BranchIcon className="sc-scope-icon" />
                  <strong title={viewedWorktree.path}>{viewedWorktree.branch}</strong>
                </div>
                <div className="sc-scope-actions">
                  <button
                    type="button"
                    className="sc-scope-btn"
                    title="Open the Files tab showing this worktree's files"
                    onClick={() => {
                      setRightSidebarTab?.('files');
                      openRightSidebar?.();
                      setSidebarTab('files');
                    }}
                  >
                    Files
                  </button>
                  <button
                    type="button"
                    className="sc-scope-btn"
                    title="Start a new chat inside this worktree"
                    onClick={() => openChatInWorktree(project.id, viewedWorktree.path)}
                  >
                    New chat
                  </button>
                  <button
                    type="button"
                    className="sc-scope-btn"
                    title={`Switch Files & Changes back to main checkout (${mainCheckoutBranch ?? project.name})`}
                    onClick={() => clearViewedWorktree(project.id)}
                  >
                    Main
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <AgentChangesList />

        <div className="sc-content">
          {errorMsg && notAGitRepo ? (
            publishOpen ? (
              <div className="publish-panel">{renderPublishForm()}</div>
            ) : (
              <div className="sc-clean">
                <div className="sc-empty-icon"><BranchIcon /></div>
                <p>Not a Git repository</p>
                <p className="sub">Publish this folder to initialize Git and push to GitHub.</p>
                <button type="button" className="publish-cta" onClick={() => void openPublish()}>Publish to GitHub</button>
              </div>
            )
          ) : errorMsg ? (
            <div className="sc-error">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--error)" strokeWidth="2">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <p>{errorMsg}</p>
            </div>
          ) : (isFetchingStatus && !gitStatus) || (isFetchingHistory && !gitHistory) ? (
            <div className="sc-loading-skeleton-container">
              <div className="skeleton-list">
                {[0, 1, 2, 3].map((idx) => (
                  <div key={idx} className="skeleton-list-item">
                    <div className="skeleton-bar skeleton-check" />
                    <div className="skeleton-bar skeleton-file" />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <>
              {needsPublish && publishOpen && (
                <div className="publish-banner">
                  {renderPublishForm()}
                </div>
              )}

              <div className="sc-tabs-bar">
                <div className="sc-tabs-track" role="tablist" aria-label="Source control views">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'changes'}
                    className={`sc-tab-btn${activeTab === 'changes' ? ' active' : ''}`}
                    onClick={() => setActiveTab('changes')}
                  >
                    <span>Changes</span>
                    <span className="sc-tab-count">{totalChanges}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'commits'}
                    className={`sc-tab-btn${activeTab === 'commits' ? ' active' : ''}`}
                    onClick={() => setActiveTab('commits')}
                  >
                    <span>Commits</span>
                    {totalCommits > 0 && <span className="sc-tab-count">{totalCommits}</span>}
                  </button>
                </div>

                {activeTab === 'changes' && totalChanges > 0 && (
                  <div className="sc-list-controls">
                    {allChangedFiles.length > 0 && (
                      <button
                        type="button"
                        className={`sc-stage-all${allStaged ? ' staged' : ''}`}
                        onClick={toggleStageAll}
                        disabled={stageAllBusy}
                        title={
                          allStaged
                            ? `Unstage all ${allChangedFiles.length} files`
                            : `Select and stage all ${allChangedFiles.length} files at once`
                        }
                        aria-pressed={allStaged}
                      >
                        {stageAllBusy ? <Spinner size={11} /> : <span className="sc-stage-all-glyph">{allStaged ? '−' : '+'}</span>}
                        <span className="sc-stage-all-label">{allStaged ? 'Unstage' : 'Stage all'}</span>
                      </button>
                    )}
                    <label className="sc-select-all" title="Select all / none">
                      <input ref={selectAllRef} type="checkbox" checked={allSelected} onChange={toggleAllFiles} aria-label="Select all files for commit" />
                      <span>{selectedCount}/{totalChanges}</span>
                    </label>
                  </div>
                )}
              </div>

              <div className="sc-section-body">
                {activeTab === 'changes' ? (
                  gitStatus && totalChanges > 0 ? (
                    <div className="sc-files">
                      {(gitStatus.conflicted ?? []).map((file) => renderFileRow(file, 'conflicted', '!', true))}
                      {gitStatus.modified.map((file) => renderFileRow(file, 'modified', 'M', true))}
                      {gitStatus.added.map((file) => renderFileRow(file, 'added', 'A', true))}
                      {gitStatus.deleted.map((file) => renderFileRow(file, 'deleted', 'D', false))}
                      {gitStatus.untracked.map((file) => renderFileRow(file, 'untracked', 'U', true))}
                    </div>
                  ) : (
                    <div className="sc-clean">
                      <div className="sc-empty-icon">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      </div>
                      <p>No uncommitted changes</p>
                      <p className="sub">Working tree is clean on {activeBranchLabel}.</p>
                    </div>
                  )
                ) : gitHistory && gitHistory.length > 0 ? (
                  <div className="sc-commits-list">
                    {gitHistory.map((entry, entryIndex) => (
                      <div key={`${entry.hash ?? 'graph'}:${entryIndex}`} className={`history-row${entry.hash ? '' : ' graph-only'}`}>
                        <span className="graph-col">{entry.graph.split('').map(renderGraphChar)}</span>
                        {entry.hash && (
                          <div className="commit-info">
                            <span className="commit-subject" title={entry.subject ?? undefined}>{entry.subject}</span>
                            <div className="commit-meta">
                              <code className="commit-hash" title={entry.hash}>{entry.hash}</code>
                              {entry.refs && <span className="commit-ref-badge" title={entry.refs}>{entry.refs}</span>}
                              <span className="commit-date" title={`Author: ${entry.author || ''}`}>{entry.date}</span>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : isFetchingHistory ? (
                  <div className="sc-loading-skeleton">
                    {[0, 1, 2, 3].map((idx) => (
                      <div key={idx} className="skeleton-item">
                        <div className="skeleton-dot" />
                        <div className="skeleton-col">
                          <div className="skeleton-bar skeleton-commit-short" />
                          <div className="skeleton-bar skeleton-commit-long" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="sc-clean">
                    <div className="sc-empty-icon"><BranchIcon /></div>
                    <p>No commits yet</p>
                    <p className="sub">This branch has no recorded commits yet.</p>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {pendingDiscardFile && createPortal(
        <ConfirmDialog
          danger
          title={`Discard changes to ${splitFilePath(pendingDiscardFile).name}?`}
          body={`All uncommitted changes to ${pendingDiscardFile} will be permanently lost.`}
          confirmLabel="Discard"
          onCancel={() => setPendingDiscardFile(null)}
          onConfirm={() => void confirmDiscardFile(pendingDiscardFile)}
        />,
        document.body,
      )}
    </>
  );
}
