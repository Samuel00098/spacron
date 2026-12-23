import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { answerLabels, type AskAnswer, type AskAttachment, type AskQuestion } from '$lib/services/structured-chat/ask';
import './AskCard.css';

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i;
const MAX_ASK_ATTACHMENTS = 20;

/** Stroke icons on a 24px grid. */
const ICONS = {
  question: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2-3 4M12 17h.01',
  left: 'M19 12H5M12 19l-7-7 7-7',
  right: 'M5 12h14M12 5l7 7-7 7',
  down: 'M6 9l6 6 6-6',
  close: 'M18 6 6 18M6 6l12 12',
  check: 'M20 6 9 17l-5-5',
  enter: 'M9 10l-5 5 5 5M20 4v7a4 4 0 0 1-4 4H4',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3M19 11a7 7 0 0 1-14 0M12 18v3',
  paperclip: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6',
};

function Icon({ name, size = 14, className }: { name: keyof typeof ICONS; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

function fileNameFromPath(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

function pathForDroppedFile(file: File): string {
  try {
    const bridge = (window as unknown as { spacronBridge?: { getPathForFile?: (f: File) => string } }).spacronBridge;
    const resolved = bridge?.getPathForFile?.(file);
    if (resolved) return resolved;
  } catch {
    // Browser / test environment without Electron bridge.
  }
  return (file as File & { path?: string }).path ?? '';
}

function attachmentFromPath(filePath: string): AskAttachment {
  const name = fileNameFromPath(filePath);
  const isImage = IMAGE_EXTENSIONS.test(name);
  let preview: string | null = null;
  if (isImage) {
    try {
      preview = convertFileSrc(filePath);
    } catch {
      preview = null;
    }
  }
  return { path: filePath, name, preview, isImage };
}

/** An agent's questions, docked above the composer or embedded inline inside a response. */
export function AskCard({ questions, keysRef, onSubmit, onSkip, onDictate, onPickFiles, variant = 'dock' }: {
  questions: AskQuestion[];
  /** Where number keys and Enter are listened for (the whole chat view). */
  keysRef?: RefObject<HTMLElement | null>;
  onSubmit: (answers: AskAnswer[]) => void;
  onSkip: () => void;
  /** Dictate into whatever field has focus. Omitted hides the mic. */
  onDictate?: () => void;
  /** Optional custom file picker override (defaults to native dialog). */
  onPickFiles?: () => Promise<AskAttachment[]>;
  /** `inline` renders inside the assistant response bubble so answers flow in place. */
  variant?: 'dock' | 'inline';
}) {
  const [answers, setAnswers] = useState<AskAnswer[]>(() => questions.map(() => ({ optionIds: [], other: '', attachments: [] })));
  const [index, setIndex] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [dropOver, setDropOver] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const otherRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const question = questions[index];
  const answer = answers[index];
  const total = questions.length;
  const answered = answerLabels(question, answer).length > 0;
  const attachments = answer.attachments ?? [];

  useEffect(() => () => {
    for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
    objectUrlsRef.current.clear();
  }, []);

  const patch = (next: Partial<AskAnswer>) => setAnswers((list) => list.map((a, i) => (i === index ? { ...a, ...next } : a)));

  function addAttachmentsForIndex(targetIndex: number, incoming: AskAttachment[]) {
    if (!incoming.length) return;
    setAttachError(null);
    setAnswers((list) => list.map((entry, i) => {
      if (i !== targetIndex) return entry;
      const existing = entry.attachments ?? [];
      const seen = new Set(existing.map((file) => file.path));
      const merged = [...existing];
      for (const file of incoming) {
        if (!file.path || seen.has(file.path)) continue;
        if (merged.length >= MAX_ASK_ATTACHMENTS) break;
        seen.add(file.path);
        merged.push(file);
      }
      const q = questions[targetIndex];
      return {
        ...entry,
        attachments: merged,
        ...(q && !q.multiple ? { optionIds: [] } : {}),
      };
    }));
  }

  function removeAttachment(path: string) {
    const gone = attachments.find((file) => file.path === path);
    if (gone?.preview && objectUrlsRef.current.has(gone.preview)) {
      URL.revokeObjectURL(gone.preview);
      objectUrlsRef.current.delete(gone.preview);
    }
    patch({ attachments: attachments.filter((file) => file.path !== path) });
  }

  async function saveImageFiles(files: File[], targetIndex: number) {
    const added: AskAttachment[] = [];
    for (const file of files) {
      try {
        const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        const name = file.name && IMAGE_EXTENSIONS.test(file.name) ? file.name : `answer-image-${Date.now()}.${ext}`;
        const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
        const path = await invoke<string>('save_pasted_image', { name, data: bytes });
        const preview = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
        if (preview) objectUrlsRef.current.add(preview);
        added.push({ path, name, preview, isImage: true });
      } catch (err) {
        setAttachError(err instanceof Error ? err.message : 'Could not attach image.');
      }
    }
    addAttachmentsForIndex(targetIndex, added);
  }

  async function handlePickFiles() {
    if (!question.allowOther) return;
    const targetIndex = index;
    setAttachError(null);
    try {
      if (onPickFiles) {
        const picked = await onPickFiles();
        addAttachmentsForIndex(targetIndex, picked);
      } else {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const picked = await open({ multiple: true, directory: false });
        const paths = (Array.isArray(picked) ? picked : picked ? [picked] : []).map(String).filter(Boolean);
        addAttachmentsForIndex(targetIndex, paths.map(attachmentFromPath));
      }
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : 'Could not attach files.');
    } finally {
      otherRef.current?.focus();
    }
  }

  async function handlePaste(event: ClipboardEvent<HTMLElement>) {
    if (!question.allowOther) return;
    const direct = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    const fromItems = direct.length
      ? []
      : Array.from(event.clipboardData?.items ?? [])
        .filter((item) => item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((f): f is File => Boolean(f));
    const images = direct.length ? direct : fromItems;
    if (!images.length) return;
    event.preventDefault();
    event.stopPropagation();
    await saveImageFiles(images, index);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (!question.allowOther) return;
    const types = Array.from(event.dataTransfer?.types ?? []);
    if (!types.includes('Files') && !types.includes('application/x-spacron-path')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropOver(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget === event.target) setDropOver(false);
  }

  async function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!question.allowOther) return;
    setDropOver(false);
    const targetIndex = index;
    const spacronPath = event.dataTransfer?.getData('application/x-spacron-path');
    if (spacronPath) {
      event.preventDefault();
      event.stopPropagation();
      addAttachmentsForIndex(targetIndex, [attachmentFromPath(spacronPath)]);
      return;
    }
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    const withPaths: AskAttachment[] = [];
    const blobImages: File[] = [];
    for (const file of files) {
      const resolved = pathForDroppedFile(file);
      if (resolved) withPaths.push(attachmentFromPath(resolved));
      else if (file.type.startsWith('image/')) blobImages.push(file);
    }
    if (withPaths.length) addAttachmentsForIndex(targetIndex, withPaths);
    if (blobImages.length) await saveImageFiles(blobImages, targetIndex);
  }

  function choose(id: string) {
    if (question.multiple) {
      patch({ optionIds: answer.optionIds.includes(id) ? answer.optionIds.filter((x) => x !== id) : [...answer.optionIds, id] });
    } else {
      // One answer only: an option replaces whatever was typed or attached.
      for (const file of attachments) {
        if (file.preview && objectUrlsRef.current.has(file.preview)) {
          URL.revokeObjectURL(file.preview);
          objectUrlsRef.current.delete(file.preview);
        }
      }
      patch({ optionIds: [id], other: '', attachments: [] });
    }
  }

  function advance() {
    if (!answered) return;
    if (index < total - 1) {
      setIndex(index + 1);
      return;
    }
    const missing = questions.findIndex((q, i) => !answerLabels(q, answers[i]).length);
    if (missing >= 0) setIndex(missing);
    else onSubmit(answers);
  }

  // Paging can disable the button that had focus, which would drop it out of the
  // chat and leave the number keys dead. The first render never takes focus.
  const shownRef = useRef(index);
  useEffect(() => {
    if (shownRef.current === index) return;
    shownRef.current = index;
    setAttachError(null);
    cardRef.current?.focus({ preventScroll: true });
  }, [index]);

  // Re-attached each render so the handler always sees the current question.
  useEffect(() => {
    const el = keysRef?.current;
    if (!el || collapsed) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const number = Number(event.key) - 1;
      if (Number.isInteger(number) && number >= 0 && number < question.options.length) {
        choose(question.options[number].id);
      } else if (question.allowOther && number === question.options.length) {
        otherRef.current?.focus();
      } else if (event.key === 'Enter' && answered && !target?.closest('a, button:not(.ask-card-option[aria-checked="true"])')) {
        advance();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    el.addEventListener('keydown', onKey, true);
    return () => el.removeEventListener('keydown', onKey, true);
  });

  const submitText = variant === 'inline'
    ? (index < total - 1 ? 'Next' : 'Send')
    : 'Continue';

  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      className={`ask-card${variant === 'inline' ? ' ask-card-inline' : ''}${dropOver ? ' drop-over' : ''}`}
      role="group"
      aria-label={question.text}
      onPaste={(event) => void handlePaste(event)}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(event) => void handleDrop(event)}
    >
      <div className="ask-card-head">
        <Icon name="question" className="ask-card-mark" />
        <div className="ask-card-title">
          {question.header && <span className="ask-card-chip">{question.header}</span>}
          <span>{question.text}</span>
        </div>
        {total > 1 && (
          <div className="ask-card-pager">
            <button type="button" aria-label="Previous question" disabled={index === 0} onClick={() => setIndex(index - 1)}><Icon name="left" /></button>
            <span>{index + 1}/{total}</span>
            <button type="button" aria-label="Next question" disabled={index === total - 1} onClick={() => setIndex(index + 1)}><Icon name="right" /></button>
          </div>
        )}
        <button type="button" className="ask-card-icon" aria-label={collapsed ? 'Expand question' : 'Collapse question'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          <Icon name="down" className={collapsed ? 'ask-card-flip' : undefined} />
        </button>
        <button type="button" className="ask-card-icon" aria-label="Skip" title="Skip" onClick={onSkip}><Icon name="close" /></button>
      </div>
      {!collapsed && (
        <>
          {question.options.length > 0 && (
            <div className="ask-card-options" role={question.multiple ? 'group' : 'radiogroup'} aria-label="Answers">
              {question.options.map((option, i) => {
                const selected = answer.optionIds.includes(option.id);
                return (
                  <button
                    key={`${index}-${option.id}`}
                    type="button"
                    role={question.multiple ? 'checkbox' : 'radio'}
                    aria-checked={selected}
                    className={`ask-card-option${selected ? ' selected' : ''}`}
                    onClick={() => choose(option.id)}
                  >
                    <kbd>{i + 1}</kbd>
                    <span className="ask-card-option-text">
                      <span>{option.label}</span>
                      {option.description && <small>{option.description}</small>}
                    </span>
                    {selected && <Icon name="check" className="ask-card-check" />}
                  </button>
                );
              })}
            </div>
          )}
          {question.allowOther && attachments.length > 0 && (
            <div className="ask-card-attachments" role="list" aria-label="Attached files">
              {attachments.map((file) => (
                <div key={file.path} className="ask-card-attachment" role="listitem" title={file.path}>
                  {file.preview ? (
                    <img src={file.preview} alt={file.name} className="ask-card-attachment-thumb" />
                  ) : (
                    <Icon name="file" size={12} className="ask-card-attachment-icon" />
                  )}
                  <span className="ask-card-attachment-name">{file.name}</span>
                  <button
                    type="button"
                    className="ask-card-attachment-remove"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => removeAttachment(file.path)}
                  >
                    <Icon name="close" size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {attachError && <div className="ask-card-error" role="alert">{attachError}</div>}
          <div className="ask-card-foot">
            {question.allowOther ? (
              <label className={`ask-card-other${answer.other.trim() || attachments.length > 0 ? ' selected' : ''}`}>
                {question.options.length > 0 && <kbd>{question.options.length + 1}</kbd>}
                <input
                  ref={otherRef}
                  value={answer.other}
                  placeholder={question.otherPlaceholder ?? (question.options.length > 0 ? 'Other (write or paste image)' : 'Write your answer or paste image')}
                  aria-label={question.options.length > 0 ? 'Other answer' : question.text}
                  onChange={(e) => patch({ other: e.target.value, ...(question.multiple || !e.target.value ? {} : { optionIds: [] }) })}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    advance();
                  }}
                />
              </label>
            ) : (
              <span className="ask-card-hint">{question.multiple ? 'Choose one or more' : ''}</span>
            )}
            {question.allowOther && (
              <button
                type="button"
                className="ask-card-icon"
                aria-label="Attach files"
                title="Attach files (or paste an image)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void handlePickFiles()}
              >
                <Icon name="paperclip" />
              </button>
            )}
            {question.allowOther && onDictate && (
              <button
                type="button"
                className="ask-card-icon"
                aria-label="Dictate answer"
                title="Dictate answer"
                // Keeps focus in the field, which is where dictation types.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { otherRef.current?.focus(); onDictate(); }}
              >
                <Icon name="mic" />
              </button>
            )}
            <button type="button" className="ask-card-skip" onClick={onSkip}>Skip</button>
            <button type="button" className="ask-card-continue" disabled={!answered} onClick={advance}>
              {submitText} <Icon name="enter" size={12} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Compact receipt shown inline inside a response after its question was answered. */
export function InlineAnswerReceipt({ answer }: { answer: string }) {
  return (
    <div className="ask-inline-answered" role="status">
      <Icon name="check" size={12} className="ask-inline-answered-icon" />
      <span className="ask-inline-answered-label">Answered</span>
      <span className="ask-inline-answered-text">{answer}</span>
    </div>
  );
}
