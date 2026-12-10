import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocus } from '$lib/react/useModalFocus';
import HunkDiffView from '$lib/components/review/HunkDiffView';
import type { ChatWorkingTreeReview } from '$lib/stores/chatDiffReview';
import './ChatDiffReview.css';

interface Props {
  title: string;
  files: { path: string; added: number; removed: number }[];
  initialPath?: string;
  onClose: () => void;
  renderDiff: (path: string) => ReactNode;
}

export default function ChatDiffReview({ title, files, initialPath, onClose, renderDiff }: Props) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  useModalFocus(dialog, onClose);

  return createPortal(
    <div className="chat-diff-backdrop" onClick={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div className="chat-diff-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="chat-diff-header">
          <strong id={titleId}>{title}</strong>
          <button type="button" onClick={onClose}>Close</button>
        </header>
        <FileReview files={files} initialPath={initialPath} renderDiff={renderDiff} />
      </div>
    </div>,
    document.body,
  );
}

export function WorkingTreeDiffReview({ review }: { review: ChatWorkingTreeReview }) {
  const heading = useRef<HTMLElement>(null);
  useEffect(() => { heading.current?.focus(); }, [review]);
  return (
    <section className="chat-diff-sidebar" aria-label="Working tree changes">
      <header className="chat-diff-header"><strong ref={heading} tabIndex={-1}>Working tree changes</strong></header>
      <FileReview key={JSON.stringify([review.projectId, review.repoPath, review.baseRef])}
        files={review.files}
        renderDiff={(path) => <HunkDiffView projectId={review.projectId} repoPath={review.repoPath}
          filePath={path} baseRef={review.baseRef} side="unstaged" readOnly />} />
    </section>
  );
}

function FileReview({ files, initialPath, renderDiff }: Pick<Props, 'files' | 'initialPath' | 'renderDiff'>) {
  const [selected, setSelected] = useState(initialPath ?? files[0]?.path);
  return (
    <div className="chat-diff-body">
      <nav aria-label="Changed files" className="chat-diff-files">
        {files.map(({ path, added, removed }) => (
          <button key={path} type="button" title={path} aria-pressed={selected === path} onClick={() => setSelected(path)}>
            <span>{path}</span>
            <span className="chat-diff-counts">
              {added > 0 && <span className="add">+{added}</span>}
              {removed > 0 && <span className="del">−{removed}</span>}
            </span>
          </button>
        ))}
      </nav>
      <section key={selected} className="chat-diff-patch" aria-label={selected ? `Diff for ${selected}` : 'Diff'}>
        {selected && renderDiff(selected)}
      </section>
    </div>
  );
}
