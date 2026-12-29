/**
 * Secret masking, private `/secret` composer delivery, and automatic redaction
 * for logs, crash reports, and persisted bot/agent memory.
 *
 * Uses Spacron's existing owner-only `pasted_secret_save` backend command
 * (`src-tauri/src/commands/pasted_secrets.rs`) so raw secret values never enter
 * chat transcripts, journals, or localStorage.
 */
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '$lib/utils/tauri';

const SECRET_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_SECRET_BYTES = 16 * 1024;

const REDACTION_RULES: Array<[RegExp, string]> = [
  // Bare JWTs (header.payload.signature)
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]'],
  // AWS long-lived (AKIA) and temporary STS (ASIA) access key IDs
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_AWS_KEY]'],
  // GitHub classic & fine-grained personal access tokens
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED_GITHUB_TOKEN]'],
  // Google / Gemini API keys
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED_GOOGLE_KEY]'],
  // Slack bot/user/app tokens
  [/\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, '[REDACTED_SLACK_TOKEN]'],
  // OpenAI, Anthropic, Stripe, xAI style sk-* keys
  [/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_API_KEY]'],
  // Bearer authorization tokens
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}\b/gi, '$1[REDACTED_TOKEN]'],
];

/** Scrub common credentials (JWTs, AWS AKIA/ASIA, API keys, Bearer tokens) from text. */
export function redactSecrets(text: string): string {
  if (!text) return text;
  let out = text;
  for (const [pattern, replacement] of REDACTION_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Display-safe mask for a secret value (never reveals the full secret). */
export function maskSecretValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length < 8) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

export type ParsedSecretCommand =
  | { ok: true; name: string; value: string; note?: string }
  | { ok: false; error: string };

/**
 * Parse `/secret` arguments in either form:
 * - `/secret OPENAI_API_KEY=sk-12345 use this for the test script`
 * - `/secret OPENAI_API_KEY sk-12345`
 */
export function parseSecretCommand(arg: string): ParsedSecretCommand {
  const trimmed = arg.trim();
  if (!trimmed) {
    return { ok: false, error: 'Usage: /secret NAME=VALUE [optional note]' };
  }

  let name = '';
  let value = '';
  let note: string | undefined;

  const eq = trimmed.indexOf('=');
  const firstSpace = trimmed.search(/\s/);

  if (eq > 0 && (firstSpace < 0 || eq < firstSpace)) {
    name = trimmed.slice(0, eq).trim();
    const rest = trimmed.slice(eq + 1).trim();
    if (!rest) return { ok: false, error: `Provide a value for ${name}: /secret ${name}=VALUE` };
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const quote = rest[0];
      const close = rest.indexOf(quote, 1);
      if (close > 1) {
        value = rest.slice(1, close);
        const tail = rest.slice(close + 1).trim();
        if (tail) note = tail;
      } else {
        value = rest.slice(1);
      }
    } else {
      const nextSpace = rest.search(/\s/);
      if (nextSpace < 0) {
        value = rest;
      } else {
        value = rest.slice(0, nextSpace);
        const tail = rest.slice(nextSpace + 1).trim();
        if (tail) note = tail;
      }
    }
  } else if (firstSpace > 0) {
    name = trimmed.slice(0, firstSpace).trim();
    const rest = trimmed.slice(firstSpace + 1).trim();
    const nextSpace = rest.search(/\s/);
    if (nextSpace < 0) {
      value = rest;
    } else {
      value = rest.slice(0, nextSpace);
      const tail = rest.slice(nextSpace + 1).trim();
      if (tail) note = tail;
    }
  } else {
    return { ok: false, error: 'Usage: /secret NAME=VALUE [optional note]' };
  }

  if (!SECRET_NAME_RE.test(name)) {
    return { ok: false, error: 'Secret name must use letters, digits, or underscores (e.g. STRIPE_KEY).' };
  }
  if (!value) {
    return { ok: false, error: `Provide a non-empty value for ${name}.` };
  }
  if (new TextEncoder().encode(value).length > MAX_SECRET_BYTES) {
    return { ok: false, error: 'Secret value exceeds the 16 KB limit.' };
  }
  return { ok: true, name, value, note };
}

/** Save a secret to Spacron's private owner-only 24h key folder and return its path. */
export async function storeMaskedSecret(name: string, value: string): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Private secret storage requires the desktop backend.');
  }
  return invoke<string>('pasted_secret_save', { name, value });
}

/** Build the safe prompt text sent to the agent (contains only the file path, never the raw value). */
export function buildSecretAgentPrompt(name: string, filePath: string, note?: string): string {
  const lines = [
    `I provided a private secret named \`${name}\` stored in a short-lived owner-only file at:`,
    filePath,
    'Read the secret directly from that file when needed. Never echo, log, or commit its raw value.',
  ];
  if (note?.trim()) {
    lines.push('', `Context: ${note.trim()}`);
  }
  return lines.join('\n');
}
