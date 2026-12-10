import { useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocus } from '$lib/react/useModalFocus';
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
  const [selected, setSelected] = useState(initialPath ?? files[0]?.path);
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
      </div>
    </div>,
    document.body,
  );
}
