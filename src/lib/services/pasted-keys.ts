import { invoke } from '@tauri-apps/api/core';
import { backendInvoke } from '$lib/services/backend';

/**
 * API keys in chat messages. A recognised key is written to a private file on
 * the machine the agent runs on, and the message gets a reference to that file,
 * so the key itself never enters the message or the chat history. Pasted keys
 * are swapped at once; typed, dictated or dropped ones when the message is sent.
 */

/** Where the agent runs: the open workspace (this PC or a remote), or always this PC. */
export type KeyHost = 'workspace' | 'local';

function run<T>(host: KeyHost, command: string, args?: Record<string, unknown>): Promise<T> {
  return host === 'local' ? invoke<T>(command, args) : backendInvoke<T>(command, args);
}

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
  value: string;
  host: KeyHost;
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

/** Keys the user chose to send as plain text, until the app restarts. */
const allowed = new Set<string>();

export function allowAsText(values: Iterable<string>): void {
  for (const value of values) allowed.add(value);
}

/** The keys in `text` that still need protecting. */
export function findPastedKeys(text: string): FoundKey[] {
  return detectKeys(text).filter((key) => !allowed.has(key.value));
}

function detectKeys(text: string): FoundKey[] {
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

const KEY_REFERENCE = /\[([A-Z][A-Z0-9_]*) is in the private file "[^"\n]*"\. Read it from there when needed and never print it\.\]/g;
const PRIVATE_KEY_BLOCK = /-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g;
const TOKEN_SHAPES: [string, RegExp][] = [
  ['AWS_ACCESS_KEY_ID', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['JWT', /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}/g],
];
const BEARER = /\b(Bearer|Basic)([ \t]+)(?=[\w\-+/=.~]*\d)[\w\-+/=.~]{16,}/gi;
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s/@]+@/gi;
/** `api_key: "…"`, `PASSWORD=…`, `"token": "…"`: a secret's name next to a value with letters and digits. */
const NAMED_SECRET = /([\w-]*(?:api[_-]?key|secret|token|password|passwd|private[_-]?key|access[_-]?key)[\w-]*)(["'`]?[ \t]*[:=][ \t]*)(["'`]?)(?!process\.|import\.|env\.|[\w.]+\()(?=[^\s"'`,;]*\d)(?=[^\s"'`,;]*[A-Za-z])[^\s"'`,;()[\]{}<>]{8,}/gi;

/**
 * `text` with every key taken out, for something that leaves the chat (an
 * export, a saved prompt). Wider than `findPastedKeys`, and it ignores what the
 * user allowed as text: losing a harmless value here is better than sharing a key.
 */
export function redactKeys(text: string): string {
  let out = text
    .replace(KEY_REFERENCE, '[$1 removed]')
    .replace(PRIVATE_KEY_BLOCK, '[PRIVATE_KEY removed]')
    .replace(KNOWN, (match, ...groups) => `[${FORMATS[groups.slice(0, FORMATS.length).findIndex((group) => group !== undefined)][0]} removed]`);
  for (const [name, shape] of TOKEN_SHAPES) out = out.replace(shape, `[${name} removed]`);
  return out
    .replace(BEARER, '$1$2[TOKEN removed]')
    .replace(URL_PASSWORD, '$1[PASSWORD removed]@')
    .replace(NAMED_SECRET, '$1$2$3[value removed]');
}

// Kept only in memory: after a restart the reference still works, but the key
// can no longer be put back as text from here.
const secured = new Map<string, SecuredKey>();

/** Delete private key files older than a day, now and every hour while the app runs. */
export function startPastedKeyCleanup(): () => void {
  // A remote cleans up its own whenever it saves another.
  const prune = () => { void invoke('pasted_secrets_prune').catch(() => {}); };
  prune();
  const timer = setInterval(prune, 60 * 60_000);
  return () => clearInterval(timer);
}

/** Save every key in `text` privately and return the text with references instead. */
export async function securePastedKeys(text: string, keys = findPastedKeys(text), host: KeyHost = 'workspace'): Promise<string> {
  const refs = new Map<string, string>();
  const saved: SecuredKey[] = [];
  try {
    for (const key of keys) {
      const id = `${key.name}\n${key.value}`;
      if (refs.has(id)) continue;
      const path = await run<string>(host, 'pasted_secret_save', { name: key.name, value: key.value });
      const ref = `[${key.name} is in the private file "${path}". Read it from there when needed and never print it.]`;
      refs.set(id, ref);
      saved.push({ ref, name: key.name, value: key.value, host, original: text.slice(key.start, key.end), hint: key.value.slice(-4), path });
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
  await run(key.host, 'pasted_secret_delete', { path: key.path }).catch(() => {});
}

/**
 * The last check before a message leaves: swap any key still in it. When that
 * is not possible this throws instead of sending, and the same message goes
 * through as plain text the second time. Slash commands are left alone, since
 * one that takes a key needs the real value.
 */
export async function secureOutgoing(text: string, { host = 'workspace' as KeyHost, readable = true } = {}): Promise<string> {
  const keys = text.trimStart().startsWith('/') ? [] : findPastedKeys(text);
  if (!keys.length) return text;
  try {
    if (!readable) throw new Error('Not everyone in this chat can open private files.');
    return await securePastedKeys(text, keys, host);
  } catch (error) {
    allowAsText(keys.map((key) => key.value));
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Not sent: this message contains an API key that could not be kept private. ${reason.replace(/\.?$/, '.')} Send it again to send the key as plain text.`);
  }
}

/** True for a file written by `pasted_secret_save`. */
export const isPastedKeyFile = (path: string) => /[\\/]spacron[\\/]pasted-keys[\\/][^\\/]+\.txt$/.test(path);
