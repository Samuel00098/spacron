import { useEffect, useId, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import HunkDiffView from '$lib/components/review/HunkDiffView';
import ChatDiffReview from './ChatDiffReview';
import './StructuredChatContext.css';

interface CheckoutChanges {
  branch: string;
  base_commit: string;
  total_additions: number;
  total_deletions: number;
  files: { path: string; additions: number; deletions: number; status: string }[];
}

interface Props {
  projectId: string | null;
  repoPath: string | null;
  projectName: string | null;
  busy: boolean;
  sources?: string[];
  draftSources: { path: string; name: string }[];
  onOpenSource: (path: string) => void;
  onAttach?: () => void;
}

const SOURCE_PREVIEW_COUNT = 3;
const RAIL_MIN_WIDTH = 1360;
const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export default function StructuredChatContext({
  projectId, repoPath, projectName, busy, sources = [], draftSources, onOpenSource, onAttach,
}: Props) {
  const panelId = useId();
  const railRef = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(false);
  const [openOverride, setOpenOverride] = useState<{ wide: boolean; open: boolean } | null>(null);
  const open = openOverride?.wide === wide ? openOverride.open : wide;
  const [showAllSources, setShowAllSources] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [changes, setChanges] = useState<CheckoutChanges | null>(null);
  const [review, setReview] = useState<CheckoutChanges | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const layout = railRef.current?.parentElement;
    if (!layout || typeof ResizeObserver === 'undefined') return;
    // Keep this threshold in step with the side-rail container query.
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= RAIL_MIN_WIDTH));
    observer.observe(layout);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!open || !projectId) return;
    let current = true;
    setChanges(null);
    setError(null);
    void invoke<CheckoutChanges>('workspace_git_worktree_diff_stat', {
      projectId, worktreePath: repoPath,
    }).then((result) => {
      if (!current) return;
      setChanges(result);
    }).catch((error: unknown) => {
      if (current) setError(String(error));
    });
    return () => { current = false; };
  }, [open, projectId, repoPath, refresh, busy]);

  const drafts = new Map(draftSources.map((source) => [source.path, source.name]));
  const allSources = [...new Set([...drafts.keys(), ...sources])];
  const visibleSources = showAllSources ? allSources : allSources.slice(0, SOURCE_PREVIEW_COUNT);
  const repoName = repoPath ? fileName(repoPath) : projectName;

  return (
    <aside ref={railRef} className="structured-chat-context" aria-label="Chat context">
      <button className="scc-toggle" type="button" aria-expanded={open} aria-controls={panelId}
        onClick={() => setOpenOverride({ wide, open: !open })}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="3" />
          <path d="M9 5v14m3-9h6m-6 4h4" />
        </svg>
        <span>Chat context</span>
        {allSources.length > 0 && <span className="scc-caption">{allSources.length} {allSources.length === 1 ? 'source' : 'sources'}</span>}
        <svg className="scc-chevron" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m4 10 4-4 4 4" /></svg>
      </button>
      {open && (
        <div id={panelId} className="scc-content">
          {projectId && (
            <section className="scc-section" aria-label="Working tree changes">
              <div className="scc-section-header">
                <span>Working tree</span>
                <button className="scc-action" type="button" onClick={() => setRefresh((value) => value + 1)}>Refresh</button>
              </div>
              {error ? (
                <p className="scc-caption" title={error}>Git changes unavailable</p>
              ) : !changes ? (
                <p className="scc-caption" role="status">Reading changes…</p>
              ) : (
                <>
                  <div className="scc-repo-row">
                    <span title={repoName ?? undefined}>{repoName ?? 'Repository'}</span>
                    <span className="scc-branch" title={changes.branch}>{changes.branch}</span>
                    <LineCounts additions={changes.total_additions} deletions={changes.total_deletions} />
                  </div>
                  {changes.files.length ? (
                    <button type="button" className="scc-action" onClick={() => setReview(changes)}>View changes</button>
                  ) : <p className="scc-caption">No working tree changes</p>}
                </>
              )}
            </section>
          )}
          <section className="scc-section" aria-label="Chat sources">
            <div className="scc-section-header">
              <span>Sources</span>
              {onAttach && <button className="scc-action" type="button" onClick={onAttach}>+ Add files</button>}
            </div>
            {visibleSources.length === 0 ? <p className="scc-caption">No files attached</p> : (
              <ul className="scc-list">
                {visibleSources.map((path) => (
                  <li key={path}>
                    <button className="scc-row" type="button" title={path} onClick={() => onOpenSource(path)}>
                      <span className="scc-name">{drafts.get(path) ?? fileName(path)}</span>
                      {drafts.has(path) && <span className="scc-caption">Draft</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {allSources.length > SOURCE_PREVIEW_COUNT && (
              <button className="scc-action scc-more" type="button" aria-expanded={showAllSources} onClick={() => setShowAllSources(!showAllSources)}>
                {showAllSources ? 'Show fewer' : `View all ${allSources.length} sources`}
              </button>
            )}
          </section>
        </div>
      )}
      {projectId && review && (
        <ChatDiffReview title="Working tree changes"
          files={review.files.map(({ path, additions, deletions }) => ({ path, added: additions, removed: deletions }))}
          onClose={() => setReview(null)}
          renderDiff={(path) => <HunkDiffView projectId={projectId} repoPath={repoPath} filePath={path}
            baseRef={review.base_commit} side="unstaged" readOnly />} />
      )}
    </aside>
  );
}

function LineCounts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="scc-counts" aria-label={`${additions} additions, ${deletions} deletions`}>
      <span>+{additions.toLocaleString()}</span>
      <span>−{deletions.toLocaleString()}</span>
    </span>
  );
}
