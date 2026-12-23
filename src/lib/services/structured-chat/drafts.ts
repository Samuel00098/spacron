/**
 * The unsent message a chat pane keeps across a reload or a reconnect.
 *
 * Orca keeps draft text *and* attachments with the pane; a structured chat has
 * no PTY to hold them, so they live here. Attachments are stored as paths (the
 * scratch file and the picked file both survive a reload); previews are not
 * stored, because a data URL of a few MB does not belong in localStorage.
 *
 * What is unsent belongs to a chat, not to the pane showing it: pane and
 * terminal numbers start over on every launch, so text kept under one turned up
 * in whichever chat was given that number next. A chat is named by its record
 * id. A plain terminal has only its number, so what is typed there is kept for
 * this launch (sessionStorage outlives a reload, not the app).
 */

/** A chat's record id, or the number of a terminal that has no record. */
export type DraftOwner = string | number;

export interface DraftAttachment {
  path: string;
  name: string;
  reference?: true;
}

export interface ChatDraft {
  text: string;
  attachments: DraftAttachment[];
}

/** Bounded so a pasted wall of text or a long list cannot fill the quota. */
const MAX_TEXT = 60_000;
const MAX_ATTACHMENTS = 12;

export function chatDraftKey(owner: DraftOwner): string {
  return `spacron_chat_draft_${owner}`;
}

function inflightKey(owner: DraftOwner): string {
  return `spacron_structured_inflight_${owner}`;
}

function storage(owner: DraftOwner): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return typeof owner === 'number' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

/** Trim a draft to what is worth keeping; null when there is nothing to keep. */
export function normalizeDraft(draft: ChatDraft): ChatDraft | null {
  const text = draft.text.slice(0, MAX_TEXT);
  const attachments = draft.attachments
    .filter((attachment) => attachment.path && attachment.name)
    .slice(0, MAX_ATTACHMENTS)
    .map(({ path, name, reference }) => ({ path, name, ...(reference === true && { reference }) }));
  if (!text.trim() && !attachments.length) return null;
  return { text, attachments };
}

export function readChatDraft(owner: DraftOwner): ChatDraft | null {
  try {
    const raw = storage(owner)?.getItem(chatDraftKey(owner));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChatDraft>;
    if (typeof parsed?.text !== 'string' || !Array.isArray(parsed.attachments)) return null;
    return normalizeDraft({ text: parsed.text, attachments: parsed.attachments as DraftAttachment[] });
  } catch {
    return null;
  }
}

/** Save, or remove the key when the draft is empty (the pane's usual state). */
export function writeChatDraft(owner: DraftOwner, draft: ChatDraft): void {
  const store = storage(owner);
  if (!store) return;
  const keep = normalizeDraft(draft);
  try {
    if (keep) store.setItem(chatDraftKey(owner), JSON.stringify(keep));
    else store.removeItem(chatDraftKey(owner));
  } catch {
    // Full or restricted storage: the draft simply does not outlive the pane.
  }
}

export function clearChatDraft(owner: DraftOwner): void {
  try {
    storage(owner)?.removeItem(chatDraftKey(owner));
  } catch {
    // Nothing saved.
  }
}

/** Remember a message while it is being sent, in case the app closes first. */
export function rememberInflightSend(owner: DraftOwner, text: string): void {
  try {
    storage(owner)?.setItem(inflightKey(owner), JSON.stringify({ text, at: Date.now() }));
  } catch {
    // Nothing to remember it with.
  }
}

export function forgetInflightSend(owner: DraftOwner): void {
  try {
    storage(owner)?.removeItem(inflightKey(owner));
  } catch {
    // Nothing saved.
  }
}

/** The message this chat was sending when the app closed, handed over once. */
export function takeInflightSend(owner: DraftOwner): { text: string; at: number } | null {
  try {
    const raw = storage(owner)?.getItem(inflightKey(owner));
    if (!raw) return null;
    forgetInflightSend(owner);
    const saved = JSON.parse(raw) as { text?: unknown; at?: unknown } | null;
    return typeof saved?.text === 'string' && saved.text && typeof saved.at === 'number'
      ? { text: saved.text, at: saved.at } : null;
  } catch {
    return null;
  }
}
