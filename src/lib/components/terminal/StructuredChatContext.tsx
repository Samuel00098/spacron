import { useEffect, useId, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { chatDiffReview } from '$lib/stores/chatDiffReview';
import './StructuredChatContext.css';

interface CheckoutChanges {
  branch: string;
  base_commit: string;
  total_additions: number;
  total_deletions: number;
  files: { path: string; additions: number; deletions: number }[];
}

interface Props {
  projectId: string | null;
  repoPath: string | null;
  projectName: string | null;
  busy: boolean;
  hidden?: boolean;
  sources?: string[];
  draftSources: { path: string; name: string; preview?: string | null }[];
  onOpenSource: (path: string) => void;
  onAttach?: () => void;
}

const SOURCE_PREVIEW_COUNT = 3;
const RAIL_MIN_WIDTH = 1360;
const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export default function StructuredChatContext({
  projectId, repoPath, projectName, busy, hidden, sources = [], draftSources, onOpenSource, onAttach,
}: Props) {
  const panelId = useId();
  const railRef = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(false);
  const [openOverride, setOpenOverride] = useState<{ wide: boolean; open: boolean } | null>(null);
  const open = openOverride?.wide === wide ? openOverride.open : wide;
  const [showAllSources, setShowAllSources] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [changes, setChanges] = useState<CheckoutChanges | null>(null);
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
    if (hidden || !open || !projectId) return;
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
  }, [hidden, open, projectId, repoPath, refresh, busy]);

  const drafts = new Map(draftSources.map((source) => [source.path, source]));
  const allSources = [...new Set([...drafts.keys(), ...sources])];
  const visibleSources = showAllSources ? allSources : allSources.slice(0, SOURCE_PREVIEW_COUNT);
  const repoName = repoPath ? fileName(repoPath) : projectName;

  return (
    <aside ref={railRef} className="structured-chat-context" aria-label="Chat context" hidden={hidden}>
      <div className="scc-surface">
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
                  <span>Changes</span>
                  <button className="scc-action scc-icon-action" type="button" aria-label="Refresh changes" title="Refresh changes"
                    onClick={() => setRefresh((value) => value + 1)}>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true"><path d="M13 7a5 5 0 1 0-.7 4M13 3v4h-4" /></svg>
                  </button>
                </div>
                {error ? (
                  <p className="scc-caption" title={error}>{/not a Git repository/i.test(error) ? 'No Git repository' : 'Git changes unavailable'}</p>
                ) : !changes ? (
                  <p className="scc-caption" role="status">Reading changes…</p>
                ) : (
                  <button type="button" className="scc-row scc-repo-row" aria-label="View changes" disabled={!changes.files.length}
                    title={changes.files.length ? 'View changes' : 'No working tree changes'}
                    onClick={() => chatDiffReview.set({
                      kind: 'working-tree',
                      projectId,
                      repoPath,
                      branch: changes.branch,
                      baseRef: changes.base_commit,
                      files: changes.files.map(({ path, additions, deletions }) => ({ path, added: additions, removed: deletions })),
                    })}>
                    <svg className="scc-row-icon" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true"><circle cx="6" cy="4" r="2" /><circle cx="6" cy="16" r="2" /><circle cx="14" cy="5" r="2" /><path d="M6 6v8m8-7c0 4-4 5-8 5" /></svg>
                    <span className="scc-repo-name" title={repoName ?? undefined}>
                      <span>{repoName ?? 'Repository'}</span>
                      <span className="scc-branch" title={changes.branch}>{changes.branch}</span>
                    </span>
                    <LineCounts additions={changes.total_additions} deletions={changes.total_deletions} />
                  </button>
                )}
              </section>
            )}
            <section className="scc-section" aria-label="Chat sources">
              <div className="scc-section-header">
                <span>Sources</span>
                {onAttach && <button className="scc-action scc-icon-action" type="button" aria-label="Add files" title="Add files" onClick={onAttach}>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
                </button>}
              </div>
              {visibleSources.length === 0 ? <p className="scc-caption">No files attached</p> : (
                <ul className="scc-list">
                  {visibleSources.map((path) => {
                    const draft = drafts.get(path);
                    return (
                      <li key={path}>
                        <button className="scc-row" type="button" title={path} onClick={() => onOpenSource(path)}>
                          {draft?.preview ? <img className="scc-source-thumb" src={draft.preview} alt="" /> : (
                            <svg className="scc-row-icon" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true"><path d="M6 2.5h5l4 4V17a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 5 17V3.5a1 1 0 0 1 1-1Z" /><path d="M11 2.5V7h4M8 10h4m-4 3h4" /></svg>
                          )}
                          <span className="scc-name">{draft?.name ?? fileName(path)}</span>
                          {draft && <span className="scc-caption">Draft</span>}
                        </button>
                      </li>
                    );
                  })}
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
      </div>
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
