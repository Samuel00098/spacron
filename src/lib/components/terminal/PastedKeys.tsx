import type { ClipboardEvent } from 'react';
import { allowAsText, findPastedKeys, forgetSecuredKey, securedKeysIn, secureOutgoing, securePastedKeys, type KeyHost, type SecuredKey } from '$lib/services/pasted-keys';
import { showToast } from '$lib/stores/notification';
import './PastedKeys.css';

type SetDraft = (update: (draft: string) => string) => void;

/** Where this chat's agent runs, and whether it may open a private file there. */
export interface KeyTarget { host?: KeyHost; readable?: boolean }

/** Take over a paste that contains API keys. Returns false when there are none. */
export function pasteKeysPrivately(event: ClipboardEvent<HTMLTextAreaElement>, setDraft: SetDraft, { host, readable = true }: KeyTarget = {}): boolean {
  const text = event.clipboardData?.getData('text/plain') ?? '';
  const keys = text ? findPastedKeys(text) : [];
  if (!keys.length) return false;
  if (!readable) {
    allowAsText(keys.map((key) => key.value));
    showToast('That looks like an API key, and it is now in your message as plain text.', 'warning', 9000, false, undefined, {
      hint: 'Not everyone in this chat can open private files, so the key could not be kept out of it.',
    });
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  const el = event.currentTarget;
  void securePastedKeys(text, keys, host).then((safe) => {
    // Read now, not at paste time: the user may have kept typing.
    const { selectionStart: from, selectionEnd: to } = el;
    setDraft((draft) => draft.slice(0, from) + safe + draft.slice(to));
    requestAnimationFrame(() => el.setSelectionRange(from + safe.length, from + safe.length));
  }).catch((error) => {
    // Pasting or sending it again goes through as text.
    allowAsText(keys.map((key) => key.value));
    showToast('The API key could not be kept private, so it was not pasted.', 'error', 9000, false, undefined, {
      hint: 'Paste it again to add it as plain text.',
      details: String(error),
    });
  });
  return true;
}

const securing = new Set<string>();

/**
 * Swap keys still in a message as it is sent. Null means do not send: it could
 * not be done (the user is told), or the same message is already on its way.
 */
export async function secureBeforeSend(text: string, target: KeyTarget = {}): Promise<string | null> {
  if (securing.has(text)) return null;
  securing.add(text);
  try {
    return await secureOutgoing(text, target);
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), 'error', 12_000);
    return null;
  } finally {
    securing.delete(text);
  }
}

/** The keys kept out of the draft, with a way to undo each one. */
export function PastedKeyList({ draft, setDraft }: { draft: string; setDraft: SetDraft }) {
  const keys = securedKeysIn(draft);
  if (!keys.length) return null;
  const replace = (key: SecuredKey, text: string) => {
    setDraft((current) => current.split(key.ref).join(text));
    void forgetSecuredKey(key);
  };
  return (
    <div className="pasted-keys" role="group" aria-label="API keys kept private">
      {keys.map((key) => (
        <div key={key.ref} className="pasted-key">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2.5" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          <span className="pasted-key-name" title="Kept out of the chat. The agent gets a private file that is deleted after a day.">
            {key.name} <span className="pasted-key-hint">••••{key.hint}</span>
          </span>
          <button type="button" onClick={() => { allowAsText([key.value]); replace(key, key.original); }}>Paste as text</button>
          <button type="button" onClick={() => replace(key, '')} aria-label={`Remove ${key.name}`}>Remove</button>
        </div>
      ))}
    </div>
  );
}
