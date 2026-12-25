import { useEffect, useRef, useState } from 'react';
import HunkDiffView from '$lib/components/review/HunkDiffView';
import type { ChatDiffRequest } from '$lib/stores/chatDiffReview';
import { DiffCard } from './TerminalChatRich';
import './ChatDiffReview.css';

export default function ChatDiffReview({ review }: { review: ChatDiffRequest }) {
  const heading = useRef<HTMLElement>(null);
  const [selection, setSelection] = useState<{ review: ChatDiffRequest; path: string } | null>(null);
  const selected = selection?.review === review
    ? selection.path
    : review.kind === 'turn' ? review.initialPath : review.files[0]?.path;
  const title = review.kind === 'turn' ? 'Turn changes' : 'Working tree changes';
  useEffect(() => { heading.current?.focus(); }, [review]);
  return (
    <section className="chat-diff-sidebar" aria-label={title}>
      <header className="chat-diff-header"><strong ref={heading} tabIndex={-1}>{title}</strong></header>
      <div className="chat-diff-body">
        <nav aria-label="Changed files" className="chat-diff-files">
          {review.files.map(({ path, added, removed, unclear }) => (
            <button key={path} type="button" title={path} aria-pressed={selected === path} onClick={() => setSelection({ review, path })}>
              <span>{path}</span>
              {unclear && <span className="chat-diff-unclear">not sure who</span>}
              <span className="chat-diff-counts">
                {added > 0 && <span className="add">+{added}</span>}
                {removed > 0 && <span className="del">−{removed}</span>}
              </span>
            </button>
          ))}
        </nav>
        {selected && (
          <section key={selected} className="chat-diff-patch" aria-label={`Diff for ${selected}`}>
            {review.kind === 'turn' ? <TurnPatch review={review} path={selected} /> : (
              <HunkDiffView projectId={review.projectId} repoPath={review.repoPath}
                filePath={selected} baseRef={review.baseRef} side="unstaged" readOnly />
            )}
          </section>
        )}
      </div>
    </section>
  );
}

function TurnPatch({ review, path }: { review: Extract<ChatDiffRequest, { kind: 'turn' }>; path: string }) {
  const patches = review.files.find((file) => file.path === path)?.patches;
  return patches?.length ? patches.map((change, index) => (
    <DiffCard key={index} change={change} bare />
  )) : <p className="tcr-muted">Line changes unavailable for this turn.</p>;
}
