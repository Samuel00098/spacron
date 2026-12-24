import { useEffect, useRef, useState } from 'react';
import { renameStructuredRecord } from '$lib/services/structured-chat/session-store';
import './ThreadTitle.css';

/** The field a thread's title turns into. Enter or clicking away saves, Escape or an empty title keeps the old one. */
export function ThreadTitleInput({ recordId, title, onDone, onSave = (next) => renameStructuredRecord(recordId, next) }: {
  recordId: string;
  title: string;
  onDone: () => void;
  /** Where the new title goes, for a row that is not a chat of its own. */
  onSave?: (title: string) => void;
}) {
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
    if (save && next && next !== title) onSave(next);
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

/** A thread's title in its header. It is renamed from the thread list, not here. */
export default function ThreadTitle({ title }: { title: string }) {
  return <span className="project-list-chat-title" title={title}>{title}</span>;
}
