import { useEffect, useId, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import HunkDiffView from '$lib/components/review/HunkDiffView';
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
const RAIL_MIN_WIDTH = 900;
const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export default function StructuredChatContext({
  projectId, repoPath, projectName, busy, sources = [], draftSources, onOpenSource, onAttach,
}: Props) {
  const panelId = useId();
  const railRef = useRef<HTMLElement>(null);
  const [wide, setWide] = useState(false);
  const [openOverride, setOpenOverride] = useState<{ wide: boolean; open: boolean } | null>(null);
  const open = openOverride?.wide === wide ? openOverride.open : wide;
  const [showFiles, setShowFiles] = useState(false);
  const [showAllSources, setShowAllSources] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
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
    if (!open || !projectId) return;
    let current = true;
    setChanges(null);
    setError(null);
    void invoke<CheckoutChanges>('workspace_git_worktree_diff_stat', {
      projectId, worktreePath: repoPath,
    }).then((result) => {
      if (!current) return;
      setChanges(result);
      setSelectedPath((path) => result.files.some((file) => file.path === path) ? path : null);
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
                  <button className="scc-repo-row scc-row" type="button" disabled={!changes.files.length}
                    aria-expanded={showFiles} onClick={() => setShowFiles(!showFiles)}>
                    <span title={repoName ?? undefined}>{repoName ?? 'Repository'}</span>
                    <span className="scc-branch" title={changes.branch}>{changes.branch}</span>
                    <LineCounts additions={changes.total_additions} deletions={changes.total_deletions} />
                  </button>
                  {!changes.files.length && <p className="scc-caption">No working tree changes</p>}
                  {showFiles && changes.files.length > 0 && (
                    <ul className="scc-list">
                      {changes.files.map((file) => (
                        <li key={file.path}>
                          <button className="scc-row" type="button" aria-pressed={selectedPath === file.path} title={file.path}
                            onClick={() => setSelectedPath((path) => path === file.path ? null : file.path)}>
                            <span className="scc-file-state" aria-label={file.status}>{file.status.slice(0, 1).toUpperCase()}</span>
                            <span className="scc-name">{file.path}</span>
                            <LineCounts additions={file.additions} deletions={file.deletions} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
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
          {projectId && changes && showFiles && selectedPath && (
            <section className="scc-diff" aria-label={`Diff for ${selectedPath}`}>
              <HunkDiffView key={selectedPath} projectId={projectId} repoPath={repoPath} filePath={selectedPath}
                baseRef={changes.base_commit} side="unstaged" readOnly />
            </section>
          )}
        </div>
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
