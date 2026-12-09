import { writable } from '$lib/stores/storeCompat';

export interface ArtifactComment {
  id: string;
  /** Quoted excerpt from the markdown document (empty for file-level comments). */
  quote: string;
  /** The user's review comment for the agent. */
  text: string;
  createdAt: number;
}

const STORAGE_KEY = 'spacron:artifact-comments';
const MAX_QUOTE_LEN = 260;

function normalizePathKey(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function loadComments(): Record<string, ArtifactComment[]> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, ArtifactComment[]> = {};
    for (const [key, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const valid = list.filter(
        (item): item is ArtifactComment =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as ArtifactComment).id === 'string' &&
          typeof (item as ArtifactComment).text === 'string' &&
          typeof (item as ArtifactComment).quote === 'string',
      );
      if (valid.length > 0) result[key] = valid;
    }
    return result;
  } catch {
    return {};
  }
}

function persistComments(map: Record<string, ArtifactComment[]>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const keys = Object.keys(map);
    if (keys.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota / privacy-mode errors.
  }
}

export const artifactCommentsStore = writable<Record<string, ArtifactComment[]>>(loadComments());

export function getArtifactComments(map: Record<string, ArtifactComment[]>, filePath: string): ArtifactComment[] {
  return map[normalizePathKey(filePath)] ?? [];
}

export function trimArtifactQuote(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_QUOTE_LEN) return collapsed;
  return `${collapsed.slice(0, MAX_QUOTE_LEN - 1).trimEnd()}…`;
}

export function addArtifactComment(filePath: string, quote: string, text: string): ArtifactComment | null {
  const cleanText = text.trim();
  if (!cleanText) return null;
  const key = normalizePathKey(filePath);
  const entry: ArtifactComment = {
    id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    quote: trimArtifactQuote(quote),
    text: cleanText,
    createdAt: Date.now(),
  };
  artifactCommentsStore.update((current) => {
    const next = { ...current, [key]: [...(current[key] ?? []), entry] };
    persistComments(next);
    return next;
  });
  return entry;
}

export function removeArtifactComment(filePath: string, commentId: string): void {
  const key = normalizePathKey(filePath);
  artifactCommentsStore.update((current) => {
    const list = (current[key] ?? []).filter((item) => item.id !== commentId);
    const next = { ...current };
    if (list.length === 0) delete next[key];
    else next[key] = list;
    persistComments(next);
    return next;
  });
}

export function clearArtifactComments(filePath: string): void {
  const key = normalizePathKey(filePath);
  artifactCommentsStore.update((current) => {
    if (!current[key]) return current;
    const next = { ...current };
    delete next[key];
    persistComments(next);
    return next;
  });
}

export function formatArtifactCommentsPrompt(filePath: string, comments: ArtifactComment[]): string {
  const displayPath = filePath.replace(/\\/g, '/');
  const header =
    comments.length === 1
      ? `Please address this review comment on \`${displayPath}\`:`
      : `Please address these ${comments.length} review comments on \`${displayPath}\`:`;
  const lines = comments.map((comment, idx) => {
    if (comment.quote) {
      return `${idx + 1}. On: "${comment.quote}"\n   Comment: ${comment.text}`;
    }
    return `${idx + 1}. ${comment.text}`;
  });
  return `${header}\n\n${lines.join('\n\n')}`;
}
