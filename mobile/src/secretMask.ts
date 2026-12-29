const SECRET_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SAFE_MODEL_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/;
const MAX_SLUG_LENGTH = 160;

export function maskSecretValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length < 8) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

/** True when the draft invokes Spacron's `/secret` private delivery command. */
export function isSecretCommand(text: string): boolean {
  return /^\/secret(?:\s|$)/i.test(text.trim());
}

/**
 * Mask a `/secret NAME=VALUE [note]` command so raw values never flash in
 * optimistic mobile chat rows before the desktop replies.
 */
export function maskSecretDraft(text: string): string {
  const trimmed = text.trim();
  const match = /^\/secret(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return text;
  const arg = (match[1] ?? '').trim();
  if (!arg) return '/secret';

  const eq = arg.indexOf('=');
  const firstSpace = arg.search(/\s/);
  if (eq > 0 && (firstSpace < 0 || eq < firstSpace)) {
    const name = arg.slice(0, eq).trim();
    const rest = arg.slice(eq + 1).trim();
    if (!rest) return `/secret ${name}=••••`;
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const quote = rest[0];
      const close = rest.indexOf(quote, 1);
      const value = close > 1 ? rest.slice(1, close) : rest.slice(1);
      const tail = close > 1 ? rest.slice(close + 1).trim() : '';
      return `/secret ${name}=${maskSecretValue(value)}${tail ? ` ${tail}` : ''}`;
    }
    const nextSpace = rest.search(/\s/);
    const value = nextSpace < 0 ? rest : rest.slice(0, nextSpace);
    const tail = nextSpace < 0 ? '' : rest.slice(nextSpace + 1).trim();
    return `/secret ${name}=${maskSecretValue(value)}${tail ? ` ${tail}` : ''}`;
  }
  if (firstSpace > 0) {
    const name = arg.slice(0, firstSpace).trim();
    const rest = arg.slice(firstSpace + 1).trim();
    const nextSpace = rest.search(/\s/);
    const value = nextSpace < 0 ? rest : rest.slice(0, nextSpace);
    const tail = nextSpace < 0 ? '' : rest.slice(nextSpace + 1).trim();
    return `/secret ${name}=${maskSecretValue(value)}${tail ? ` ${tail}` : ''}`;
  }
  return '/secret ••••';
}

export function isValidSecretName(name: string): boolean {
  return SECRET_NAME_RE.test(name.trim());
}

/** Build a `/secret` command string from the mobile Secret Composer sheet. */
export function buildSecretCommand(name: string, value: string, note?: string): string {
  const cleanName = name.trim();
  const cleanValue = value.trim();
  const cleanNote = note?.trim();
  const needsQuote = /\s/.test(cleanValue);
  const encodedValue = needsQuote ? `"${cleanValue.replace(/"/g, '\\"')}"` : cleanValue;
  return `/secret ${cleanName}=${encodedValue}${cleanNote ? ` ${cleanNote}` : ''}`;
}

/** Validate a user-typed custom model slug (matches desktop `normalizeCustomModelSlug`). */
export function normalizeCustomModelSlug(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SLUG_LENGTH) return null;
  if (trimmed.toLowerCase() === 'default') return null;
  if (!SAFE_MODEL_SLUG_RE.test(trimmed)) return null;
  return trimmed;
}

/** Short token count like `142k` or `1.2M`. */
export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(Math.round(tokens));
}

/** Format elapsed duration for a subagent (`42s`, `3m 12s`). */
export function formatSubagentElapsed(startedAt?: number | null, completedAt?: number | null, now = Date.now()): string | null {
  if (!startedAt || startedAt <= 0) return null;
  const end = completedAt && completedAt >= startedAt ? completedAt : now;
  const seconds = Math.max(0, Math.floor((end - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${minutes}m ${rem}s` : `${minutes}m`;
}
