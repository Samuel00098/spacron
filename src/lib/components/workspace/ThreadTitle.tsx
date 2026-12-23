import { useEffect, useRef, useState } from 'react';
import { renameStructuredRecord } from '$lib/services/structured-chat/session-store';
import './ThreadTitle.css';

/** The field a thread's title turns into. Enter or clicking away saves, Escape or an empty title keeps the old one. */
export function ThreadTitleInput({ recordId, title, onDone }: { recordId: string; title: string; onDone: () => void }) {
  const [value, setValue] = useState(title);
  const input = useRef<HTMLInputElement>(null);
  // Leaving the field blurs it as well, so only the first way out counts.
  const done = useRef(false);
  const openedAt = useRef(Date.now());

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  function finish(save: boolean) {
    if (done.current) return;
    done.current = true;
    const next = value.trim();
    if (save && next && next !== title) renameStructuredRecord(recordId, next);
    onDone();
  }

  return (
    <input
      ref={input}
      className="thread-title-input"
      aria-label="Thread title"
      value={value}
      maxLength={120}
      spellCheck={false}
      onChange={(event) => setValue(event.target.value)}
      onBlur={(event) => {
        // A double click also opens the chat, whose composer takes the focus as it appears.
        if (event.relatedTarget instanceof HTMLTextAreaElement && Date.now() - openedAt.current < 600) {
          requestAnimationFrame(() => input.current?.focus());
        } else finish(true);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') finish(true);
        else if (event.key === 'Escape') finish(false);
      }}
    />
  );
}

/** A thread's title in its header. Click it to rename the thread. */
export default function ThreadTitle({ recordId, title }: { recordId: string; title: string }) {
  const [editing, setEditing] = useState<string | null>(null);
  if (editing === recordId) {
    return <ThreadTitleInput key={recordId} recordId={recordId} title={title} onDone={() => setEditing(null)} />;
  }
  return (
    <span
      className="project-list-chat-title thread-title"
      role="button"
      tabIndex={0}
      aria-label={`Rename thread: ${title}`}
      title={`${title}\nClick to rename`}
      onClick={() => setEditing(recordId)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== 'F2' && event.key !== ' ') return;
        event.preventDefault();
        setEditing(recordId);
      }}
    >
      {title}
    </span>
  );
}
