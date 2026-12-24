import { invoke } from '@tauri-apps/api/core';

/**
 * API keys pasted into a chat box. A recognised key is written to a private
 * file and the draft gets a reference to that file, so the key itself never
 * enters the message, the saved draft or the chat history.
 */

export interface FoundKey {
  start: number;
  end: number;
  name: string;
  value: string;
}

export interface SecuredKey {
  /** What stands in the draft for the key. */
  ref: string;
  name: string;
  /** Exactly what was pasted, for "Paste as text". */
  original: string;
  /** Last characters, to tell two keys apart. */
  hint: string;
  path: string;
}

const FORMATS: [string, string][] = [
  ['ANTHROPIC_API_KEY', String.raw`sk-ant-[\w-]{20,}`],
  ['OPENROUTER_API_KEY', String.raw`sk-or-[\w-]{20,}`],
  // Needs a long unbroken run with a digit, so a slug such as `sk-my-page` is not a key.
  ['OPENAI_API_KEY', String.raw`sk-(?=[\w-]*\d)(?=[\w-]*[A-Za-z0-9]{16})[\w-]{20,}`],
  ['GOOGLE_API_KEY', String.raw`AIza[\w-]{35}`],
  ['GITHUB_TOKEN', String.raw`gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{40,}`],
  ['GITLAB_TOKEN', String.raw`glpat-[\w-]{20,}`],
  ['GROQ_API_KEY', String.raw`gsk_[A-Za-z0-9]{30,}`],
  ['XAI_API_KEY', String.raw`xai-[A-Za-z0-9]{30,}`],
  ['NVIDIA_API_KEY', String.raw`nvapi-[\w-]{30,}`],
  ['PERPLEXITY_API_KEY', String.raw`pplx-[A-Za-z0-9]{30,}`],
  ['HF_TOKEN', String.raw`hf_[A-Za-z0-9]{30,}`],
  ['STRIPE_SECRET_KEY', String.raw`[sr]k_(?:live|test)_[A-Za-z0-9]{20,}`],
  ['STRIPE_WEBHOOK_SECRET', String.raw`whsec_[A-Za-z0-9+/=]{24,}`],
  ['SLACK_TOKEN', String.raw`xox[abeprs]-[\w-]{20,}`],
  ['SENDGRID_API_KEY', String.raw`SG\.[\w-]{16,}\.[\w-]{16,}`],
  ['SUPABASE_SECRET_KEY', String.raw`sb_secret_[\w-]{20,}`],
  ['LINEAR_API_KEY', String.raw`lin_api_[A-Za-z0-9]{30,}`],
  ['NOTION_TOKEN', String.raw`ntn_[A-Za-z0-9]{30,}`],
  ['NPM_TOKEN', String.raw`npm_[A-Za-z0-9]{36}`],
];
const KNOWN = new RegExp(String.raw`(?<![\w-])(?:${FORMATS.map(([, source]) => `(${source})`).join('|')})`, 'g');

/** A `.env` line whose name says it is a secret, whatever the value's format. */
const ENV_LINE = /^[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]*)[ \t]*=[ \t]*(["']?)([^\s"']{16,})\2[ \t]*$/gm;
const SECRET_NAME = /(?:^|_)(?:API_?KEY|SECRET(?:_KEY)?|SECRET_ACCESS_KEY|ACCESS_KEY|PRIVATE_KEY|TOKEN|PASSWORD)(?:_|$)/;
/** Values under these names are shipped to browsers, so they are not secret. */
const PUBLIC_NAME = /^(?:NEXT_PUBLIC|VITE|EXPO_PUBLIC|REACT_APP|PUBLIC|NUXT_PUBLIC)_/;
const RANDOM_VALUE = /^(?=.*\d)(?=.*[A-Za-z])[\w\-+/=.~]+$/;

export function findPastedKeys(text: string): FoundKey[] {
  const found: FoundKey[] = [];
  for (const match of text.matchAll(ENV_LINE)) {
    const [line, name, , value] = match;
    if (PUBLIC_NAME.test(name)) continue;
    KNOWN.lastIndex = 0;
    const known = KNOWN.exec(value)?.[0] === value;
    if (!known && !(SECRET_NAME.test(name) && RANDOM_VALUE.test(value))) continue;
    found.push({ start: match.index, end: match.index + line.length, name, value });
  }
  const lines = [...found];
  for (const match of text.matchAll(KNOWN)) {
    const start = match.index;
    if (lines.some((key) => start >= key.start && start < key.end)) continue;
    // A public name keeps its value even when the format is known.
    const before = text.slice(text.lastIndexOf('\n', start - 1) + 1, start);
    if (PUBLIC_NAME.test(before.replace(/^\s*(?:export\s+)?/, ''))) continue;
    const name = FORMATS[match.slice(1).findIndex((group) => group !== undefined)][0];
    found.push({ start, end: start + match[0].length, name, value: match[0] });
  }
  return found.sort((a, b) => a.start - b.start);
}

// Kept only in memory: after a restart the reference still works, but the key
// can no longer be put back as text from here.
const secured = new Map<string, SecuredKey>();

/** Delete private key files older than a day, now and every hour while the app runs. */
export function startPastedKeyCleanup(): () => void {
  const prune = () => { void invoke('pasted_secrets_prune').catch(() => {}); };
  prune();
  const timer = setInterval(prune, 60 * 60_000);
  return () => clearInterval(timer);
}

/** Save every key in `text` privately and return the text with references instead. */
export async function securePastedKeys(text: string, keys = findPastedKeys(text)): Promise<string> {
  const refs = new Map<string, string>();
  const saved: SecuredKey[] = [];
  try {
    for (const key of keys) {
      const id = `${key.name}\n${key.value}`;
      if (refs.has(id)) continue;
      const path = await invoke<string>('pasted_secret_save', { name: key.name, value: key.value });
      const ref = `[${key.name} is in the private file "${path}". Read it from there when needed and never print it.]`;
      refs.set(id, ref);
      saved.push({ ref, name: key.name, original: text.slice(key.start, key.end), hint: key.value.slice(-4), path });
    }
  } catch (error) {
    for (const key of saved) void forgetSecuredKey(key);
    throw error;
  }
  for (const key of saved) secured.set(key.ref, key);
  let out = '';
  let at = 0;
  for (const key of keys) {
    out += text.slice(at, key.start) + refs.get(`${key.name}\n${key.value}`);
    at = key.end;
  }
  return out + text.slice(at);
}

/** The keys a draft currently refers to, in the order they were pasted. */
export function securedKeysIn(draft: string): SecuredKey[] {
  if (!secured.size || !draft) return [];
  return [...secured.values()].filter((key) => draft.includes(key.ref));
}

/** Delete a key's private file; its reference stops working. */
export async function forgetSecuredKey(key: SecuredKey): Promise<void> {
  secured.delete(key.ref);
  await invoke('pasted_secret_delete', { path: key.path }).catch(() => {});
}
