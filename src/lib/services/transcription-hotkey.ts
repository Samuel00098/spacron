import { get, writable } from '$lib/stores/storeCompat';
import {
  activeSessionId,
  devActiveSessionId,
  devSessions,
  requestTerminalInput,
  sendAgentPromptDirect,
  sessions,
  type TerminalSessionInfo,
} from '$lib/stores/terminal';
import { transcriptionAutoSend, voiceInputProvider, voiceRefinementEnabled } from '$lib/stores/settings';
import { recordTranscription } from '$lib/stores/voiceHistory';
import {
  createVoiceInputSession,
  refineVoiceTranscript,
  type VoiceInputSession,
} from '$lib/services/voice-input';
import { refineVoicePrompt } from '$lib/services/voice-refinement';
import { correctDictation, restoreCodeNames } from './dictation-context';
import { getActiveEditorVocabulary } from './editor-symbols';
import { extractFileMentionCandidates, resolveProjectFileMentions } from './file-mentions';
import { showToast } from '$lib/stores/notification';
import { interactionMode } from '$lib/stores/interactionMode';

/**
 * Transcription mode: speak once, land the text somewhere useful.
 *
 * Deliberately separate from the floating bar's realtime conversation mode (a
 * live speech-to-speech call). No reply is ever synthesized; this is pure
 * speech-to-text, WhisperFlow-style.
 *
 * The gesture:
 *
 *   hotkey (F9 by default)  start dictating
 *   ...speak, pause, keep speaking — pauses do NOT end it...
 *   hotkey again / Escape   end, then paste everything at once
 *   Ctrl/Cmd+Escape         discard without pasting
 *
 * Pauses are the subtle part. The VAD finalizes an utterance after ~800 ms of
 * silence, far shorter than an ordinary thinking pause, so the original
 * single-shot design (deliver on the first `onResult`) chopped any sentence you
 * paused inside. Utterances are banked in `accumulated` and the mic is re-armed;
 * only `finalizeListening` ends a dictation. The session is kept in
 * conversation mode so re-arming skips getUserMedia — that latency is what
 * would otherwise swallow the first word after each pause.
 *
 * The target is chosen when the capture starts (`startListening`) and held in
 * `targetField` / `targetSessionId`. It then FOLLOWS THE USER: clicking (or
 * tabbing) into another text box while — or just after — speaking retargets the
 * dictation there, so a sentence begun over a terminal still lands in the box
 * you moved to.
 *
 * What must NOT retarget is focus the user did not direct: the bar's mic button
 * stealing the caret, a toast, a re-render, a dialog autofocusing its own field.
 * `retargetDuringCapture` therefore takes two votes — the landing has to BE a
 * text surface (or a terminal), and `wasUserDirected` has to place the user's
 * own pointer/Tab on it. Blindly re-reading the focused element at delivery is
 * the original bug and is still wrong.
 *
 * Delivery seams (do not add new ones):
 * - Focused text field (input / textarea / contenteditable) → inserted at the
 *   caret, newlines preserved. This is the WhisperFlow-style path. `focusin`
 *   remembers the last such field so clicking the bar's mic (which steals
 *   focus) does not lose it -- but focusing a terminal CLEARS that memory, so
 *   the terminal always wins while the caret is in it.
 * - Terminal sessions → `sendAgentPromptDirect` (bracketed paste + echo
 *   confirm + Enter retry for TUI agent CLIs, plain text + `\r` for shells)
 *   when auto-send is on, or a silent xterm paste via `requestTerminalInput`
 *   when off. Target = whichever world's active session was activated most
 *   recently (see `resolveTargetSession`).
 *
 * Transcript cleanup into plain SHELLS is mechanical only
 * (`refineVoiceTranscript`, spoken punctuation + fillers + newline flattening).
 * No AI refinement on purpose — it must never reword shell commands. Text
 * fields and terminals running an agent CLI DO get the AI polish pass when
 * voice refinement is enabled; that is prose, not a command. The polish is
 * started during pauses (`schedulePolishAhead`) so it is often already done
 * when the dictation ends.
 */

export type TranscriptionState = 'idle' | 'listening' | 'processing';

export const transcriptionState = writable<TranscriptionState>('idle');

/**
 * Live input level (RMS, 0..~0.3) while dictating, for the indicator's meter.
 * A pill that only says "Listening" cannot tell you the mic is muted, aimed at
 * the wrong device, or simply not hearing you — which is the failure people
 * describe as "it transcribed nothing and I don't know why".
 */
export const transcriptionLevel = writable<number>(0);

/** Words banked so far in this dictation — proof the words are landing. */
export const transcriptionWordCount = writable<number>(0);
export const transcriptionComposerPreview = writable('');
/** True only after STT finished and the optional AI rewrite pass is running. */
export const transcriptionRefining = writable<boolean>(false);

/**
 * A dictation is committed and either arming (mic still opening), listening, or
 * processing. Differs from `transcriptionState` on purpose: the phase stays
 * 'idle' while the mic is opening, which used to leave the surface with NOTHING
 * to show for the first beat — or forever, when getUserMedia stalls. Any
 * surface that wants "I'm on" has to light up from the moment the capture is
 * committed, not from `onStart`.
 */
export const transcriptionActive = writable<boolean>(false);

/**
 * Where the live dictation is aimed right now, so each surface can say what
 * this mic is actually feeding. Text fields get the same treatment as the
 * meter: a pill that only says "Listening" cannot tell you the words are
 * heading for the chat composer, the terminal, or some unrelated box — which
 * is the "it just isn't showing anything" failure. The chat composer swims its
 * own indicator on `kind === 'chat'`; the CLI pill labels the target instead,
 * so what you are dictating into is never a mystery.
 */
export type TranscriptionTarget =
  | { kind: 'chat'; label: string }
  | { kind: 'field'; label: string }
  | { kind: 'terminal'; label: string };
export const transcriptionTarget = writable<TranscriptionTarget | null>(null);
/** The chat message box the live dictation is headed for, if it is one. */
export const dictationComposer = writable<Element | null>(null);

const CHAT_COMPOSERS = '.terminal-chat-composer, .chat-mode-composer, .arena-prompt';

/**
 * The gesture is a TAP, not a hold, and that is deliberate.
 *
 * Push-to-talk (hold the key, release to send) was tried here and reverted: a
 * deliberate keypress routinely lasts longer than any threshold that could
 * still tell it apart from a hold, so an ordinary tap was read as a release
 * and the dictation delivered itself before the user had said a word. The pill
 * flashed and vanished, and Escape had nothing left to cancel. Tap to start,
 * tap again (or Escape) to send.
 */

let phase: TranscriptionState = 'idle';
let starting = false;
// The terminal session this dictation is aimed at, resolved when the capture
// starts. Cleared by a mid-dictation retarget, which makes `deliver` resolve it
// again at the moment of delivery — the pane the user clicked into is only
// reliably active by then.
let targetSessionId: number | null = null;
// The field the transcript belongs to: snapshotted when the capture STARTS, and
// updated by `retargetDuringCapture` when the user deliberately moves the caret
// to another text surface. Never re-read `lastEditableEl` at delivery time —
// incidental focus moves (the mic button, a toast, a re-render) would otherwise
// let a stale remembered field swallow a transcript meant for the terminal.
let targetField: EditableTarget | null = null;
let voiceSession: VoiceInputSession | null = null;
let keyHandlerInstalled = false;
/**
 * Every finalized utterance so far in THIS dictation.
 *
 * The VAD ends an utterance after ~800 ms of silence, which is far shorter than
 * a normal thinking pause. Delivering on the first one (the old single-shot
 * behaviour) chopped any sentence you paused inside. Utterances are collected
 * here and the mic is re-armed instead; nothing is delivered until you end the
 * dictation yourself.
 */
let accumulated: string[] = [];
/** Live non-final text from streaming engines (e.g. Web Speech interim results). */
let interimText = '';
/**
 * Tracks the active dictation span typed live inside an <input> / <textarea>
 * (including all agent chat composers). As chunks arrive, this exact slice is
 * updated in place so the user watches words type inside the composer instead
 * of waiting until the end or reading a separate preview box above it.
 */
type LiveDictationSpan = {
  el: HTMLInputElement | HTMLTextAreaElement;
  start: number;
  end: number;
  text: string;
  leadingSpace: boolean;
  trailingSpace: boolean;
};
let liveSpan: LiveDictationSpan | null = null;
/** True once the user has ended the dictation and we're draining the last audio. */
let finalizing = false;
/** Guards against double delivery: onEnd can fire more than once during the
 *  drain (teardown re-entry, a late engine event), and each of those used to
 *  be an invitation to deliver again. */
let deliveryStarted = false;
/**
 * Consecutive failed re-arm attempts after the capture graph stopped on its
 * own mid-dictation (webspeech engines end the recognizer after long silences;
 * devices hiccup). Reset by every successful `onStart`. Past the cap we stop
 * retrying and deliver what was said rather than looping forever.
 */
let rearmFailures = 0;
const MAX_REARM_FAILURES = 3;
/**
 * When the mic actually went live for THIS dictation, used only to stamp a
 * duration onto the history entry. Zero means "never started", which is what
 * makes the duration optional rather than a bogus 0 ms.
 */
let captureStartedAt = 0;

function setPhase(next: TranscriptionState) {
  phase = next;
  transcriptionState.set(next);
  if (next !== 'listening') transcriptionLevel.set(0);
  if (next === 'idle') transcriptionWordCount.set(0);
}

/** Rough word count of everything banked so far, for the indicator. */
function publishWordCount(): void {
  const words = accumulated.join(' ').trim();
  transcriptionWordCount.set(words ? words.split(/\s+/).length : 0);
}

/** A terminal pane's hidden focus sink — never treated as a text field. */
function isXtermHelper(el: HTMLElement): boolean {
  return !!el.closest('.xterm');
}

type EditableTarget =
  | { kind: 'input'; el: HTMLInputElement | HTMLTextAreaElement }
  | { kind: 'rich'; el: HTMLElement }
  | { kind: 'preview'; iframe: HTMLIFrameElement; origin: string };

type PreviewInsertWaiter = {
  target: Extract<EditableTarget, { kind: 'preview' }>;
  resolve: (ok: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
};

let previewTarget: Extract<EditableTarget, { kind: 'preview' }> | null = null;
const previewInsertWaiters = new Map<string, PreviewInsertWaiter>();

/** The focused element, if spoken text can be typed straight into it. */
function focusedEditableTarget(): EditableTarget | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return isXtermHelper(el) ? null : { kind: 'input', el };
  }
  if (el instanceof HTMLElement && el.isContentEditable) return { kind: 'rich', el };
  return null;
}

function applyInputRange(
  el: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  start: number,
  end: number,
  dispatchChange: boolean,
): void {
  el.setRangeText(text, start, end, 'end');
  // Trigger React's internal value tracker for controlled inputs/textareas
  try {
    const proto =
      typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : undefined;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : undefined;
    descriptor?.set?.call(el, el.value);
  } catch {
    // Prototype descriptor set is a React enhancement; don't let it fail delivery
  }
  try {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    if (dispatchChange) {
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  } catch {
    // Ignore event dispatch failure in non-standard environments
  }
  // Keep the latest dictated words scrolled into view inside tall composers.
  try {
    if (typeof el.scrollHeight === 'number' && (el.selectionEnd ?? 0) >= el.value.length) {
      el.scrollTop = el.scrollHeight;
    }
  } catch {
    // Non-DOM test stubs may not expose scrollTop/scrollHeight
  }
}

/**
 * Remove any live-dictated text currently shown in a field (e.g. on cancel or
 * when the user retargets dictation to a different box/terminal mid-speech).
 */
function revertLiveSpan(): void {
  const span = liveSpan;
  liveSpan = null;
  if (!span || !span.el.isConnected) return;
  try {
    if (span.el.value.slice(span.start, span.end) === span.text) {
      applyInputRange(span.el, '', span.start, span.end, false);
    }
  } catch {
    // Never let a revert failure disrupt teardown
  }
}

/**
 * Write or update the live dictation span directly inside an input/textarea.
 * Returns true if the span was updated in place.
 */
function syncLiveSpan(
  target: Extract<EditableTarget, { kind: 'input' }>,
  nextText: string,
  dispatchChange = false,
): boolean {
  const el = target.el;
  if (!el.isConnected) return false;
  try {
    if (liveSpan && liveSpan.el === el) {
      // Verify our span hasn't been externally overwritten by a manual edit.
      if (el.value.slice(liveSpan.start, liveSpan.end) === liveSpan.text) {
        const written = nextText
          ? `${liveSpan.leadingSpace ? ' ' : ''}${nextText}${liveSpan.trailingSpace ? ' ' : ''}`
          : '';
        applyInputRange(el, written, liveSpan.start, liveSpan.end, dispatchChange);
        liveSpan.end = liveSpan.start + written.length;
        liveSpan.text = written;
        return true;
      }
      // User edited around/inside the span; stop tracking the stale offsets.
      liveSpan = null;
      return false;
    }
    if (liveSpan && liveSpan.el !== el) {
      revertLiveSpan();
    }
    if (!nextText) return false;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    const before = el.value.slice(0, start);
    const after = el.value.slice(end);
    const leadingSpace = before.length > 0 && !/\s$/.test(before);
    const trailingSpace = after.length > 0 && !/^\s/.test(after);
    const written = `${leadingSpace ? ' ' : ''}${nextText}${trailingSpace ? ' ' : ''}`;
    applyInputRange(el, written, start, end, dispatchChange);
    liveSpan = {
      el,
      start,
      end: start + written.length,
      text: written,
      leadingSpace,
      trailingSpace,
    };
    return true;
  } catch {
    return false;
  }
}

/** Reflect the current accumulated + interim transcript live inside the active composer/field. */
function publishLiveComposerText(): void {
  const combined = [...accumulated, interimText].filter(Boolean).join(' ').trim();
  const cleaned = combined ? (cleanTranscript(combined, true) ?? '') : '';
  transcriptionComposerPreview.set(cleaned);
  const field = liveEditable(targetField);
  if (field && field.kind === 'input') {
    syncLiveSpan(field, cleaned, false);
  }
}

/**
 * Insert `text` at the caret of the focused editable. Inputs/textareas use
 * `setRangeText` (+ a dispatched input event so React/Vue bindings see it);
 * rich editors take `execCommand('insertText')`, which every WebView engine
 * still honours for caret insertion.
 */
function insertIntoEditable(target: EditableTarget, text: string): boolean | Promise<boolean> {
  if (target.kind === 'preview') {
    const contentWindow = target.iframe.contentWindow;
    if (!contentWindow || !target.origin) return false;
    const requestId = `preview-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        previewInsertWaiters.delete(requestId);
        resolve(false);
      }, 1500);
      previewInsertWaiters.set(requestId, { target, resolve, timer });
      try {
        contentWindow.postMessage(
          { type: 'forge-preview:insert-text', requestId, text },
          target.origin,
        );
      } catch {
        clearTimeout(timer);
        previewInsertWaiters.delete(requestId);
        resolve(false);
      }
    });
  }
  try {
    if (target.kind === 'input') {
      const el = target.el;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? start;
      applyInputRange(el, text, start, end, true);
      return true;
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return false;
    return document.execCommand('insertText', false, text);
  } catch {
    return false;
  }
}

/**
 * The terminal the user is actually working in.
 *
 * There are two independent terminal worlds — the agent room (`sessions` /
 * `activeSessionId`) and the dev-terminal room (`devSessions` /
 * `devActiveSessionId`) — and each remembers its own active session
 * indefinitely. This used to be `activeSessionId ?? devActiveSessionId`, which
 * always preferred the agent room whenever it held anything at all: dictating
 * into the dev terminal delivered the transcript to an off-screen session and
 * reported success, so the text simply never appeared.
 *
 * `lastActivatedAt` is the tiebreak, since activating a pane stamps it.
 */
function resolveTargetSession(): number | null {
  const agentId = get(activeSessionId);
  const devId = get(devActiveSessionId);
  if (agentId == null) return devId;
  if (devId == null) return agentId;

  const activatedAt = (id: number, list: TerminalSessionInfo[]) =>
    list.find((session) => session.id === id)?.lastActivatedAt ?? 0;
  return activatedAt(devId, get(devSessions)) > activatedAt(agentId, get(sessions))
    ? devId
    : agentId;
}

// Clicking the bar's mic button (or any UI) steals focus from the field the
// user was typing in. Remember the last editable that held the caret anywhere
// in the app so "insert at cursor" survives that focus steal. Tracked lazily
// with one focusin listener for the module's lifetime.
let lastEditableEl: EditableTarget | null = null;
let focusTrackerInstalled = false;

/**
 * The element the user last pressed a pointer on, and whether the last focus
 * move came from Tab. Together these separate "I clicked into that box" from
 * "focus moved on its own" — the mic button, a toast, a re-render, or a dialog
 * that opens on a click and autofocuses its own field. Only the former may
 * redirect a dictation that is already running.
 */
let lastPointerDownEl: HTMLElement | null = null;
let tabbedFocus = false;

function handlePreviewFocusEvent(event: Event): void {
  const detail = (event as CustomEvent).detail as {
    iframe?: HTMLIFrameElement;
    origin?: string;
    editable?: boolean;
  } | null;
  const iframe = detail?.iframe;
  const origin = typeof detail?.origin === 'string' ? detail.origin : '';
  if (!iframe || !origin) return;
  const target: Extract<EditableTarget, { kind: 'preview' }> = {
    kind: 'preview',
    iframe,
    origin,
  };
  if (detail?.editable) {
    previewTarget = target;
    retargetDuringCapture(target, iframe);
  } else if (previewTarget?.iframe === iframe) {
    // Blurring the iframe to click the floating mic is the expected start
    // gesture. Keep the page target long enough for startListening to snapshot
    // it; a generic parent button must not erase the user's caret.
    if (starting || phase === 'listening') return;
    previewTarget = null;
    if (targetField?.kind === 'preview' && targetField.iframe === iframe) {
      targetField = null;
      targetSessionId = null;
    }
  }
}

function handlePreviewInsertResultEvent(event: Event): void {
  const detail = (event as CustomEvent).detail as {
    iframe?: HTMLIFrameElement;
    origin?: string;
    requestId?: string;
    ok?: boolean;
  } | null;
  const requestId = typeof detail?.requestId === 'string' ? detail.requestId : '';
  if (!requestId) return;
  const waiter = previewInsertWaiters.get(requestId);
  if (!waiter) return;
  if (waiter.target.iframe !== detail?.iframe || waiter.target.origin !== detail?.origin) return;
  clearTimeout(waiter.timer);
  previewInsertWaiters.delete(requestId);
  waiter.resolve(Boolean(detail?.ok));
}

/** Did the user themselves put the caret on `el`, with the gesture that just
 *  happened? Tab always counts. A pointer counts when it landed on the surface
 *  itself — clicking a button that then opens a dialog and focuses a field in it
 *  lands on the button, not on the field, so it does not. */
function wasUserDirected(el: HTMLElement): boolean {
  if (tabbedFocus) return true;
  const from = lastPointerDownEl;
  if (!from) return false;
  if (from === el || el.contains(from) || from.contains(el)) return true;
  // Terminals hand focus to a hidden helper textarea that is a SIBLING of the
  // screen you actually clicked, so containment never holds inside one. Same
  // `.xterm` root is the equivalent test there.
  const term = el.closest('.xterm');
  return !!term && from.closest('.xterm') === term;
}

/**
 * Move a dictation in flight to the text surface the user just put the caret in.
 * `target` is null for a terminal, which is deliberately NOT resolved to a
 * session here — the pane activation that follows a click into a terminal can
 * land after this focus event, so the session is read again in `deliver`.
 */
function retargetDuringCapture(target: EditableTarget | null, el: HTMLElement) {
  if (phase !== 'listening' && !starting) return;
  if (get(interactionMode) === 'chat' && (el.closest?.('.cli-mode-layer') || isXtermHelper(el))) return;
  if (!wasUserDirected(el)) return;
  const movingOffSpan = liveSpan && (target?.kind !== 'input' || liveSpan.el !== target.el);
  if (movingOffSpan) {
    revertLiveSpan();
  }
  targetField = target;
  targetSessionId = null;
  publishTarget(target, null);
  if (movingOffSpan && target?.kind === 'input' && (accumulated.length > 0 || interimText)) {
    publishLiveComposerText();
  }
}

function installFocusTracker() {
  if (focusTrackerInstalled || typeof document === 'undefined') return;
  document.addEventListener(
    'pointerdown',
    (event) => {
      lastPointerDownEl = event.target instanceof HTMLElement ? event.target : null;
      tabbedFocus = false;
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if ((event as KeyboardEvent).key !== 'Tab') return;
      tabbedFocus = true;
      lastPointerDownEl = null;
    },
    true,
  );
  document.addEventListener(
    'focusin',
    (event) => {
      const el = event.target;
      if (!(el instanceof HTMLElement)) return;
      // Focus landed inside a terminal: the caret is there now, so a field
      // remembered from earlier must stop claiming the next transcript.
      if (isXtermHelper(el)) {
        previewTarget = null;
        lastEditableEl = null;
        retargetDuringCapture(null, el);
        return;
      }
      const target =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
          ? { kind: 'input' as const, el }
          : el.isContentEditable
            ? { kind: 'rich' as const, el }
            : null;
      // A landing that is neither a text surface nor a terminal leaves the
      // target alone — that is the mic-button/toast case the snapshot exists for.
      if (target) {
        previewTarget = null;
        lastEditableEl = target;
        retargetDuringCapture(target, el);
      }
    },
    true,
  );
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('spacron-preview-focus', handlePreviewFocusEvent);
    window.addEventListener('spacron-preview-insert-text-result', handlePreviewInsertResultEvent);
  }
  focusTrackerInstalled = true;
}

/** Install the focus bridge before a toolbar button can steal iframe focus. */
export function primeTranscriptionTargetTracking(): void {
  installFocusTracker();
}

/** Drop a remembered field that has since been unmounted. */
function liveEditable(target: EditableTarget | null): EditableTarget | null {
  if (!target) return null;
  if (target.kind === 'preview') {
    const iframeIsLive = target.iframe.isConnected && target.iframe.classList.contains('is-active');
    if (!iframeIsLive) {
      if (previewTarget?.iframe === target.iframe) previewTarget = null;
      if (targetField?.kind === 'preview' && targetField.iframe === target.iframe) targetField = null;
      return null;
    }
    return target;
  }
  if (!target.el.isConnected) {
    if (lastEditableEl === target) lastEditableEl = null;
    return null;
  }
  return target;
}

function findChatComposerElement(): HTMLTextAreaElement | HTMLInputElement | null {
  if (typeof document === 'undefined') return null;
  return (
    document.querySelector<HTMLTextAreaElement | HTMLInputElement>('.chat-mode-composer textarea') ??
    document.querySelector<HTMLTextAreaElement | HTMLInputElement>('.chat-mode-composer-area textarea') ??
    document.querySelector<HTMLTextAreaElement | HTMLInputElement>('.chat-mode-composer textarea:not([disabled])') ??
    document.querySelector<HTMLTextAreaElement | HTMLInputElement>('.chat-mode-composer input') ??
    document.querySelector<HTMLTextAreaElement | HTMLInputElement>('.chat-mode-composer-area input') ??
    document.querySelector<HTMLTextAreaElement | HTMLInputElement>(
      '.chat-mode-composer textarea, .chat-mode-composer-area textarea, .chat-mode-composer input'
    )
  );
}

/** Where a capture started: the element under the caret NOW, else the last one. */
function resolveEditableTarget(): EditableTarget | null {
  installFocusTracker();
  if (get(interactionMode) === 'chat') {
    const active = focusedEditableTarget();
    if (active && active.kind !== 'preview' && !active.el.closest?.('.cli-mode-layer')) {
      return active;
    }
    const last = liveEditable(lastEditableEl);
    if (last && last.kind !== 'preview' && !last.el.closest?.('.cli-mode-layer')) {
      return last;
    }
    const composerEl = findChatComposerElement();
    if (composerEl) {
      return { kind: 'input', el: composerEl };
    }
    return null;
  }
  const preview = previewTarget && liveEditable(previewTarget);
  return preview ?? focusedEditableTarget() ?? liveEditable(lastEditableEl);
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  // Ctrl/Cmd+Escape is the discard path. Plain Escape ENDS the dictation and
  // pastes (WhisperFlow-style) — but while the mic is still opening (phase not
  // yet 'listening') there is nothing to end, and finalizeListening would
  // silently ignore the key. That dead keypress read as "Escape needs two or
  // three tries", so while starting it cancels instead.
  if (event.ctrlKey || event.metaKey || starting) {
    abortTranscription();
  } else {
    finalizeListening();
  }
}

function installKeyHandler() {
  if (keyHandlerInstalled || typeof document === 'undefined') return;
  document.addEventListener('keydown', handleKeydown, true);
  keyHandlerInstalled = true;
}

function removeKeyHandler() {
  if (!keyHandlerInstalled || typeof document === 'undefined') return;
  document.removeEventListener('keydown', handleKeydown, true);
  keyHandlerInstalled = false;
}

function teardownMic() {
  removeKeyHandler();
  if (voiceSession) {
    const session = voiceSession;
    voiceSession = null;
    session.setConversationMode(false);
    session.stop();
  }
}

/** Reset everything this dictation owned and return to idle. */
function resetToIdle() {
  clearPolishAhead();
  targetSessionId = null;
  targetField = null;
  captureStartedAt = 0;
  accumulated = [];
  interimText = '';
  liveSpan = null;
  finalizing = false;
  deliveryStarted = false;
  starting = false;
  transcriptionTarget.set(null);
  dictationComposer.set(null);
  transcriptionComposerPreview.set('');
  transcriptionRefining.set(false);
  transcriptionActive.set(false);
  setPhase('idle');
}

/**
 * Kick off delivery exactly once per dictation. `onEnd` can arrive several
 * times while a dictation is being drained (the teardown stop re-enters it,
 * webspeech fires its own), and every one of those used to be a fresh chance
 * to paste the transcript twice.
 */
function beginDelivery(): void {
  if (deliveryStarted) return;
  deliveryStarted = true;
  void deliver();
}

/**
 * The capture graph stopped while the user was still dictating (webspeech
 * engines end the recognizer after a long silence; devices hiccup). Re-arm
 * instead of delivering — an unexpected onEnd used to be treated as "the mic
 * died, ship what we have", which chopped the dictation at that silence. If
 * re-arming keeps failing, hand over whatever was banked rather than binning
 * it or looping.
 */
function scheduleRearm(): void {
  queueMicrotask(() => {
    if (finalizing || phase !== 'listening') return;
    if (!voiceSession || rearmFailures >= MAX_REARM_FAILURES) {
      if (accumulated.length) beginDelivery();
      else {
        teardownMic();
        resetToIdle();
      }
      return;
    }
    void voiceSession.start().catch((error) => {
      console.error('Transcription failed to re-arm:', error);
      rearmFailures += 1;
      scheduleRearm();
    });
  });
}

/**
 * Mechanical cleanup, and the only cleanup a shell payload ever gets.
 *
 * Spoken punctuation ("comma" → ",", "quote" → '"'), hesitation fillers, and
 * the technical pass — "get hub" → GitHub, "a p i" → API, "dash dash force" →
 * --force, "dot ts" → .ts. All of it is deterministic and word-bounded, which
 * is why it is safe over a shell command; the AI rewrite is not, and shells
 * never see it.
 *
 * `allowNewLines` doubles as "this is prose": text fields keep their line
 * breaks AND get sentence capitalization, while terminals get a single
 * shell-safe line with the casing exactly as spoken.
 */
function cleanTranscript(raw: string, allowNewLines: boolean): string | null {
  const text = refineVoiceTranscript(allowNewLines ? correctDictation(raw) : raw, {
    allowNewLines,
    spokenEdits: allowNewLines,
    spokenPunctuation: true,
    capitalizeSentences: allowNewLines,
  });
  return text || null;
}

/** Very short dictations ("yes", "run it") gain nothing from a model call. */
const MIN_POLISH_WORDS = 3;

/** A terminal whose input is a prompt for an agent CLI rather than a shell. */
function isAgentTerminal(sessionId: number | null): boolean {
  if (sessionId == null) return false;
  const match = (session: TerminalSessionInfo) => session.id === sessionId;
  return Boolean((get(sessions).find(match) ?? get(devSessions).find(match))?.agentPreset);
}

function shouldPolish(text: string, isField: boolean, sessionId: number | null): boolean {
  return (
    get(voiceRefinementEnabled) &&
    text.split(/\s+/).length >= MIN_POLISH_WORDS &&
    (isField || isAgentTerminal(sessionId))
  );
}

/**
 * Polishing ahead: while the speaker pauses, the words so far are already sent
 * for cleanup. If nothing more is said, ending the dictation picks up a result
 * that is finished or well under way. One request at a time; a stale result is
 * simply not used, because the text has to match exactly.
 */
const POLISH_AHEAD_DELAY_MS = 150;
/** Past this, re-sending the whole text at every pause costs more than it saves. */
const POLISH_AHEAD_MAX_CHARS = 6_000;
type PolishResult = Awaited<ReturnType<typeof refineVoicePrompt>>;
let polishAheadTimer: ReturnType<typeof setTimeout> | null = null;
let polishAhead: { text: string; result: Promise<PolishResult | null>; done: boolean } | null = null;

function cancelPolishTimer(): void {
  if (polishAheadTimer) clearTimeout(polishAheadTimer);
  polishAheadTimer = null;
}

function clearPolishAhead(): void {
  cancelPolishTimer();
  polishAhead = null;
}

function schedulePolishAhead(): void {
  cancelPolishTimer();
  if (!get(voiceRefinementEnabled)) return;
  polishAheadTimer = setTimeout(() => {
    polishAheadTimer = null;
    if (finalizing || phase !== 'listening' || (polishAhead && !polishAhead.done)) return;
    const isField = liveEditable(targetField) != null || get(interactionMode) === 'chat';
    const sessionId = isField ? null : targetSessionId ?? resolveTargetSession();
    const text = cleanTranscript(accumulated.join(' '), isField) ?? '';
    if (text.length > POLISH_AHEAD_MAX_CHARS || !shouldPolish(text, isField, sessionId)) return;
    if (polishAhead?.text === text) return;
    const entry: NonNullable<typeof polishAhead> = {
      text,
      done: false,
      result: refineVoicePrompt(text, { allowForModelProviders: true })
        .catch(() => null)
        .finally(() => { entry.done = true; }),
    };
    polishAhead = entry;
  }, POLISH_AHEAD_DELAY_MS);
}

async function polishTranscript(text: string): Promise<PolishResult> {
  const ahead = polishAhead?.text === text ? await polishAhead.result : null;
  // A head start that found no model says nothing new: do not wait twice.
  return ahead ?? refineVoicePrompt(text, { allowForModelProviders: true });
}

/**
 * A human name for the field a dictation landed in, for the history list.
 * Everything is read defensively — this runs on whatever element happened to
 * hold the caret, and a missing label must never cost the user their words.
 */
function describeField(target: EditableTarget): string {
  if (target.kind === 'preview') return 'Preview page input';
  const el = target.el as HTMLElement & { placeholder?: string; name?: string };
  try {
    const aria = el.getAttribute?.('aria-label')?.trim();
    if (aria) return aria;
    const placeholder = el.placeholder?.trim();
    if (placeholder) return placeholder;
    const name = el.name?.trim();
    if (name) return name;
    const id = el.id?.trim();
    if (id) return id;
  } catch {
    /* exotic element — fall through to the generic label */
  }
  return 'Text field';
}

/** "Claude — Terminal 3" style label for a dictation that went to a terminal. */
function describeSession(sessionId: number): string {
  const find = (list: TerminalSessionInfo[]) => list.find((session) => session.id === sessionId);
  const session = find(get(sessions)) ?? find(get(devSessions));
  const name = session?.agentName?.trim() || session?.title?.trim();
  return name ? `${name} (terminal ${sessionId})` : `Terminal ${sessionId}`;
}

/**
 * Publish where a dictation is aimed, so indicators can name their mode: the
 * conversational composer ("a chat message"), a named terminal, or a text
 * field. `sessionId` is null while the target is a terminal that has not been
 * resolved to a session yet — resolve best-effort so the label is still right.
 */
function publishTarget(field: EditableTarget | null, explicitSessionId: number | null): void {
  try {
    const element = field && field.kind !== 'preview'
      ? field.el as Element
      : !field && get(interactionMode) === 'chat' ? findChatComposerElement() : null;
    dictationComposer.set(element?.closest?.(CHAT_COMPOSERS) ? element : null);
    if (get(interactionMode) === 'chat') {
      transcriptionTarget.set({ kind: 'chat', label: 'a chat message' });
      return;
    }
    if (field) {
      if (field.kind === 'preview') {
        transcriptionTarget.set({ kind: 'field', label: describeField(field) });
        return;
      }
      const el = field.el as HTMLElement;
      if (el.closest?.('.chat-mode-composer')) {
        transcriptionTarget.set({ kind: 'chat', label: 'a chat message' });
        return;
      }
      transcriptionTarget.set({ kind: 'field', label: describeField(field) });
      return;
    }
    const sessionId = explicitSessionId ?? resolveTargetSession();
    transcriptionTarget.set(
      sessionId != null
        ? { kind: 'terminal', label: describeSession(sessionId) }
        : { kind: 'terminal', label: 'a terminal' },
    );
  } catch {
    transcriptionTarget.set(
      get(interactionMode) === 'chat'
        ? { kind: 'chat', label: 'a chat message' }
        : field
          ? { kind: 'field', label: 'a text field' }
          : { kind: 'terminal', label: 'a terminal' },
    );
  }
}

/**
 * Log the dictation, whatever happens to it next.
 *
 * Called BEFORE delivery on purpose: a transcript that could not be inserted
 * (the field went away, the terminal session died) is exactly the one the user
 * most wants to find in history and copy out by hand.
 */
function logToHistory(input: {
  mechanical: string;
  finalText: string;
  field: EditableTarget | null;
  sessionId: number | null;
}): void {
  try {
    recordTranscription({
      text: input.finalText,
      raw: input.mechanical,
      target: input.field ? 'field' : 'terminal',
      targetLabel: input.field
        ? describeField(input.field)
        : input.sessionId != null
          ? describeSession(input.sessionId)
          : undefined,
      provider: get(voiceInputProvider),
      durationMs: captureStartedAt ? Date.now() - captureStartedAt : undefined,
      refined: input.finalText !== input.mechanical,
    });
  } catch (error) {
    // History is a nicety; delivery is the job. Never let one break the other.
    console.error('Could not record the dictation in voice history:', error);
  }
}

/**
 * End the dictation: join everything captured, clean it, and place it.
 *
 * Cleanup is two-stage. `cleanTranscript` is the mechanical pass (spoken
 * punctuation, filler words, newline flattening) that always runs — it is what
 * shell payloads get, since a shell command must never be reworded. Text
 * fields and agent terminals additionally get the optional AI polish (`refineVoicePrompt`) when
 * the user has voice refinement enabled: that is the WhisperFlow/Typeless
 * "make it a clean paragraph" step, and it is safe here because the target is
 * prose, not a command.
 */
async function deliver(): Promise<void> {
  setPhase('processing');
  let field = liveEditable(targetField);
  if (!field && get(interactionMode) === 'chat') {
    const composerEl = findChatComposerElement();
    if (composerEl) {
      field = { kind: 'input', el: composerEl };
    }
  }
  const allowNewLines = field != null;
  const text = cleanTranscript(accumulated.join(' '), allowNewLines) ?? '';
  teardownMic();
  if (!text) {
    revertLiveSpan();
    resetToIdle();
    return;
  }
  // Show the complete drained transcript inside the composer immediately —
  // never make the user stare at a blank box while AI refinement runs.
  if (field?.kind === 'input') {
    syncLiveSpan(field, text, false);
  }
  // Null means either "aimed at a terminal but retargeted mid-dictation" or
  // "the remembered field is gone" — both want the terminal the user is in NOW,
  // so it is settled before the polish gives them time to move on.
  // In chat mode, never fallback to a terminal session under any circumstances.
  const sessionId = (field || get(interactionMode) === 'chat') ? null : targetSessionId ?? resolveTargetSession();
  let finalText = text;
  if (shouldPolish(text, field != null, sessionId)) {
    transcriptionRefining.set(true);
    try {
      const refined = await polishTranscript(text);
      // A polish pass that comes back empty (provider chain exhausted, empty
      // model reply) must never erase what was actually said.
      // Agent prompts stay on one line: a bare newline can submit half of one.
      if (refined.text) finalText = field ? refined.text : refined.text.replace(/\s*\n+\s*/g, ' ').trim();
    } catch (error) {
      console.error('Transcript polish failed; keeping the mechanical cleanup:', error);
    } finally {
      transcriptionRefining.set(false);
    }
  }
  if (field && /\b(function|variable|method|class|component|property|interface) /i.test(finalText)) {
    finalText = restoreCodeNames(finalText, getActiveEditorVocabulary());
  }
  if (field && extractFileMentionCandidates(finalText).length > 0) {
    try {
      const { activeProject } = await import('$lib/stores/workspace');
      finalText = await resolveProjectFileMentions(finalText, get(activeProject)?.root_path);
    } catch {
      finalText = await resolveProjectFileMentions(finalText, null);
    }
  }
  logToHistory({ mechanical: text, finalText, field, sessionId });
  try {
    // The field this dictation is aimed at wins: the one the caret was in when
    // the capture started, or the one the user deliberately clicked into since.
    // Incidental focus moves never get here — see `retargetDuringCapture`.
    if (field) {
      if (field.kind === 'input' && liveSpan && liveSpan.el === field.el) {
        if (!syncLiveSpan(field, finalText, true)) {
          if (!(await insertIntoEditable(field, finalText))) {
            showToast('Could not insert the transcript at the cursor.', 'error');
          }
        }
        liveSpan = null;
        return;
      }
      if (!(await insertIntoEditable(field, finalText))) {
        showToast('Could not insert the transcript at the cursor.', 'error');
      }
      return;
    }

    if (sessionId == null) {
      showToast('Click into a terminal or text field first, because there is nowhere to put the transcript.', 'error');
      return;
    }
    if (get(transcriptionAutoSend)) {
      const sent = await sendAgentPromptDirect(sessionId, finalText);
      if (!sent) {
        showToast('Could not reach the terminal session, so the transcript was discarded.', 'error');
      }
    } else {
      requestTerminalInput(sessionId, finalText);
    }
  } catch (error) {
    console.error('Transcription delivery failed:', error);
    showToast('Failed to deliver the transcript.', 'error');
  } finally {
    resetToIdle();
  }
}

async function startListening(): Promise<void> {
  // Snapshot BOTH kinds of target up front: whichever held the caret when the
  // capture started (now, or the last field before focus moved to the bar's
  // mic button) is where the transcript lands — unless the user moves the caret
  // to another text surface before it ends, which retargets it.
  // A mic that belongs to one terminal names it, so a pane outside the project
  // session lists (a standalone terminal chat) still receives the words.
  const explicitSession = requestedSessionId;
  requestedSessionId = null;
  const inChat = explicitSession == null && get(interactionMode) === 'chat';
  const field = explicitSession == null ? resolveEditableTarget() : null;
  const sessionId = explicitSession ?? ((field || inChat) ? null : resolveTargetSession());
  if (!field && sessionId == null) {
    showToast(
      inChat
        ? 'Could not find a chat composer to dictate into.'
        : 'Click into a terminal or text field first, then speak.',
      'error',
    );
    starting = false;
    return;
  }
  targetSessionId = sessionId;
  targetField = field;
  transcriptionActive.set(true);
  publishTarget(field, sessionId);
  accumulated = [];
  finalizing = false;

  const session = createVoiceInputSession(
    {
      onStart: () => {
        starting = false;
        // A live capture graph means the re-arm machinery is healthy again.
        rearmFailures = 0;
        // Only the FIRST start of a dictation is its beginning — the mic is
        // re-armed after every pause, and each of those calls this too.
        if (!captureStartedAt) captureStartedAt = Date.now();
        setPhase('listening');
      },
      // More words are coming, so the text so far is not final.
      onSpeechStart: cancelPolishTimer,
      onSpeechContinue: cancelPolishTimer,
      onAudioLevel: (rms) => {
        if (phase === 'listening') transcriptionLevel.set(rms);
      },
      onInterim: (transcript) => {
        if (finalizing || phase !== 'listening') return;
        interimText = transcript.trim();
        publishLiveComposerText();
      },
      onResult: (transcript) => {
        // One utterance, not the whole dictation. Bank it, type it live into
        // the composer/field, and keep the mic live; `finalizeListening` is
        // the only thing that ends a dictation.
        const hadPreview = !!interimText;
        interimText = '';
        const piece = transcript.trim();
        if (piece) {
          accumulated.push(piece);
          publishWordCount();
        }
        if (piece || hadPreview) publishLiveComposerText();
        // The flush that `stop()` triggers arrives here too — `onEnd` delivers
        // right after, so don't re-arm into a session we're tearing down.
        if (finalizing || phase !== 'listening') return;
        if (piece) schedulePolishAhead();
        // Re-arm out of band: `start()` re-entering the session from inside its
        // own callback is asking for trouble, and a warm re-arm is cheap.
        queueMicrotask(() => {
          if (finalizing || phase !== 'listening') return;
          void voiceSession?.start().catch((error) => {
            console.error('Transcription failed to re-arm:', error);
          });
        });
      },
      onError: (message) => {
        // A failure during delivery (e.g. the final drain's STT call erroring)
        // must not clobber the processing state — but silencing it entirely
        // used to make a failed transcription look like lost words. Surface
        // it; whatever was banked still delivers when onEnd lands.
        showToast(message, 'error');
        if (phase === 'processing') return;
        teardownMic();
        resetToIdle();
      },
      onEnd: () => {
        // If the user ended the dictation, this is the moment the last flushed
        // utterance has landed — deliver everything banked, exactly once.
        if (finalizing) {
          beginDelivery();
          return;
        }
        // Otherwise the capture stopped while the dictation was still live:
        // webspeech engines auto-end after long silences, devices hiccup. Try
        // to keep listening instead of delivering half a sentence — an older
        // version treated every unexpected onEnd as "the mic died" and shipped
        // the banked text at the first pause.
        if (phase === 'listening') scheduleRearm();
      },
    },
    {
      mode: 'utterances',
      // A dictating speaker does not stop for the transcriber. Under the
      // default short pre-roll, everything said more than ~1.4 s into the gap
      // while the previous utterance was still going through STT was dropped
      // on the floor — the words simply never appeared, with no error.
      gapCapture: 'continuous',
      // Stream live chunks into any editable input/textarea/composer, not just
      // one hard-coded composer class, so every agent composer gets live typing.
      shouldPreview: () => targetField?.kind === 'input' || get(dictationComposer) != null,
      getContext: () => accumulated.join(' '),
    },
  );

  if (!session.isSupported()) {
    showToast('Voice input is not supported with the current provider.', 'error');
    starting = false;
    return;
  }

  voiceSession = session;
  // Keep the capture graph warm between utterances so re-arming after a pause
  // skips getUserMedia + AudioContext setup — that latency is what would
  // otherwise swallow the first word after every pause.
  session.setConversationMode(true);
  installKeyHandler();
  try {
    await session.start();
  } catch (error) {
    console.error('Transcription failed to start:', error);
    teardownMic();
    resetToIdle();
    showToast('Could not start the microphone.', 'error');
  }
}

/** End the dictation and deliver everything captured so far. */
function finalizeListening(): void {
  if (phase !== 'listening' || finalizing) return;
  finalizing = true;
  // Instant feedback: flip the pill out of "Listening" NOW. Draining the last
  // audio through STT takes a beat — seconds for local models on a long
  // utterance — and the pill sitting on "Listening" through that drain is
  // exactly why Escape felt like it needed two or three presses.
  setPhase('processing');
  const session = voiceSession;
  if (!session) {
    // Nothing to drain — deliver whatever was banked.
    beginDelivery();
    return;
  }
  // Leaving keep-warm makes stop() release the mic instead of parking it, so
  // `onEnd` fires once the final flushed utterance has landed in `accumulated`
  // — that is where delivery happens.
  session.setConversationMode(false);
  session.stop();
}

/**
 * Discard the dictation without delivering. Bound to Ctrl/Cmd+Escape while
 * listening (plain Escape while the mic is still opening).
 */
export function abortTranscription(): void {
  // Only a live capture — or a startup still in flight — can be cancelled;
  // delivery in flight runs to completion.
  if (phase !== 'listening' && !starting) return;
  // Clear state BEFORE releasing the mic. `teardownMic` stops the session,
  // which fires `onEnd`, and a stale "the graph stopped on its own" reaction
  // would happily deliver the very transcript the user just threw away — or
  // resurrect a dictation they cancelled before the mic ever opened.
  revertLiveSpan();
  resetToIdle();
  teardownMic();
}

/** Finish an active dictation from the floating bar without starting a new capture. */
export function sendTranscriptionNow(): void {
  if (starting || phase !== 'listening') return;
  finalizeListening();
}

/**
 * The hotkey entry point. Idle → listen; listening → end and paste;
 * processing → ignored (delivery already in flight).
 *
 * Pressing the hotkey again is the same gesture as Escape: both end the
 * dictation. Nothing is delivered until one of them happens, which is what
 * lets you pause mid-thought without losing the sentence.
 */
let requestedSessionId: number | null = null;

/** Dictate into one specific terminal session, wherever it is shown. */
export function toggleSessionTranscription(sessionId: number): void {
  if (phase === 'idle' && !starting) requestedSessionId = sessionId;
  toggleTerminalTranscription();
}

export function toggleTerminalTranscription(): void {
  if (starting || phase === 'processing') return;
  if (phase === 'listening') {
    finalizeListening();
    return;
  }
  starting = true;
  void startListening();
}

/**
 * Entry point for the floating bar's mic button — the same single-shot
 * transcription, just triggered from the bar instead of the global hotkey.
 * Returns false when a capture is already running elsewhere.
 */
export function startBarTranscription(): boolean {
  if (starting || phase !== 'idle') return false;
  starting = true;
  void startListening();
  return true;
}

/**
 * Dedicated chat-mode dictation entry point (bound to F9 / shortcut in chat mode).
 * In chat mode, dictation must NEVER bleed into code or terminal modes. It guarantees
 * the chat composer is focused and receives the transcript.
 */
export function toggleChatModeTranscription(): void {
  if (starting || phase === 'processing') return;
  if (phase === 'listening') {
    finalizeListening();
    return;
  }
  const composer = findChatComposerElement();
  composer?.focus?.();
  starting = true;
  void startListening();
}
